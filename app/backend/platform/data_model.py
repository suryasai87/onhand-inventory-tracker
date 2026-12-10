"""``GET /api/data-model`` — the ER explorer payload (the er-data-model payload shape).

Tables, columns, comments, primary keys, domains and relationships all come from ``inventory/schema.py`` (the same
declarations the DDL is generated from); row counts come from the live tier when it answers. The architecture model
places the systems of record outside the Databricks boundary.
"""
from __future__ import annotations

from backend.core.config import get_settings
from backend.inventory import schema
from backend.inventory.snapshot import Snapshot

PG_TYPE = {"TEXT": "TEXT", "DOUBLE PRECISION": "DOUBLE", "INTEGER": "INTEGER", "BIGSERIAL": "BIGINT",
           "TIMESTAMPTZ": "TIMESTAMPTZ", "DATE": "DATE", "BOOLEAN": "BOOLEAN", "JSONB": "JSONB"}


def _ends(text: str) -> list[str]:
    return [c.strip() for c in text.strip("()").split(",")]


def relationships(app_schema: str) -> list[dict]:
    out = []
    for i, (ft, fc, tt, tc, label) in enumerate(schema.RELATIONSHIPS, start=1):
        out.append({"id": f"rel-{i:02d}", "from": f"{app_schema}.{ft}.{fc}", "to": f"{app_schema}.{tt}.{tc}",
                    "label": label, "from_table": f"{app_schema}.{ft}", "from_columns": _ends(fc),
                    "to_table": f"{app_schema}.{tt}", "to_columns": _ends(tc), "kind": "lakebase",
                    "enforced": not (ft == "inventory_alert" and fc == "request_id")})
    return out


def architecture(app_schema: str, lakebase_tables: int, lakebase_rows: int, uc_catalog: str) -> dict:
    t = lambda name: f"{app_schema}.{name}"  # noqa: E731
    nodes = [
        {"id": "erp", "label": "ERP", "vendor": "Material master · POs · goods receipts", "kind": "external",
         "zone": "outside", "col": 0, "row": 0, "logo": None, "mono": "ERP",
         "summary": "System of record for materials, suppliers and purchase orders (simulated in this demo).",
         "facts": [{"label": "Tracker reads", "value": "Material, supplier and plant master; goods receipts"},
                   {"label": "Tracker writes", "value": "Approved replenishment → purchase order (simulated PO number)"}],
         "targets": [t("material"), t("supplier"), t("replenishment_request")]},
        {"id": "mes", "label": "MES", "vendor": "Goods issues to work orders", "kind": "external", "zone": "outside",
         "col": 0, "row": 1, "logo": None, "mono": "MES",
         "summary": "Shop-floor consumption posted against released work orders (the plant-floor simulator stands in).",
         "facts": [{"label": "Tracker reads", "value": "Goods issues (consumption)"}, {"label": "Write-back", "value": "No"}],
         "targets": [t("inventory_movement")]},
        {"id": "wms", "label": "WMS", "vendor": "Storage locations · cycle counts", "kind": "external", "zone": "outside",
         "col": 0, "row": 2, "logo": None, "mono": "WMS",
         "summary": "Warehouse balances and cycle counts.",
         "facts": [{"label": "Tracker reads", "value": "Cycle counts, storage locations"}, {"label": "Write-back", "value": "No"}],
         "targets": [t("inventory_position"), t("inventory_movement")]},
        {"id": "inbox", "label": "Responsible people", "vendor": "Planners · approvers · site directors",
         "kind": "external", "zone": "outside", "col": 0, "row": 3, "logo": None, "mono": "@",
         "summary": "Each email goes to the person routed for the site and material category.",
         "facts": [{"label": "Receives", "value": "Below-threshold, escalation and replenishment emails"}],
         "targets": [t("notification")]},
        {"id": "lakebase", "label": f"Lakebase · {app_schema}", "kind": "store", "zone": "inside", "col": 1, "row": 0,
         "lane": "lakebase", "products": ["lakebase"], "tables": lakebase_tables, "rows": lakebase_rows,
         "summary": "Operational store: positions, thresholds, ledger, alerts, requests and the email outbox."},
        {"id": "uc", "label": f"Unity Catalog · {uc_catalog}", "kind": "service", "zone": "inside", "col": 2, "row": 0,
         "products": ["unity-catalog"], "items": [f"{uc_catalog}.{app_schema}.v_email_dispatch"],
         "summary": "The Lakebase database registered as a catalog — governed, read by the SQL warehouse."},
        {"id": "alerts", "label": "Databricks SQL alerts", "kind": "service", "zone": "inside", "col": 3, "row": 0,
         "products": ["unity-catalog"], "items": ["low-stock emails", "replenishment emails"],
         "summary": "One alert per email type, evaluated per batch by a one-time job run that emails the recipient."},
        {"id": "app", "label": "Databricks App", "kind": "consumer", "zone": "inside", "col": 1, "row": 1,
         "products": ["databricks-apps"],
         "items": ["Control Tower", "On-hand Inventory", "Alerts", "Replenishment", "Email Outbox", "Simulator",
                   "Routing & Settings"],
         "summary": "Assesses every movement against thresholds, routes emails, runs the replenishment workflow."},
    ]
    edges = [
        {"id": "arch-erp-lakebase", "from": "erp", "to": "lakebase", "label": "master data + goods receipts", "kind": "read"},
        {"id": "arch-mes-lakebase", "from": "mes", "to": "lakebase", "label": "goods issues", "kind": "read"},
        {"id": "arch-wms-lakebase", "from": "wms", "to": "lakebase", "label": "cycle counts", "kind": "read"},
        {"id": "arch-app-lakebase", "from": "app", "to": "lakebase", "label": "assess · alert · request", "kind": "flow"},
        {"id": "arch-lakebase-uc", "from": "lakebase", "to": "uc", "label": "registered in UC (no copy)", "kind": "flow"},
        {"id": "arch-uc-alerts", "from": "uc", "to": "alerts", "label": "warehouse reads the batch", "kind": "flow"},
        {"id": "arch-alerts-inbox", "from": "alerts", "to": "inbox", "label": "email to the respective person", "kind": "flow"},
    ]
    return {"title": "On-hand Inventory Tracker on Databricks — plant systems to the responsible person's inbox",
            "boundary": "Databricks", "nodes": nodes, "edges": edges}


def data_model(snap: Snapshot, row_counts: dict[str, int] | None = None) -> dict:
    s = get_settings()
    sch = s.app_schema
    counts = row_counts or {t.name: len(snap.rows(t.name)) for t in schema.TABLES}
    tables = []
    for t in schema.TABLES:
        tables.append({
            "name": t.name, "full_name": f"{sch}.{t.name}", "schema": sch, "store": "lakebase", "comment": t.comment,
            "row_count": int(counts.get(t.name, 0)), "primary_key": list(t.primary_key), "primary_key_source": "declared",
            "columns": [{"name": c.name, "type": PG_TYPE.get(c.type, c.type), "nullable": c.nullable, "comment": c.comment}
                        for c in t.columns],
            "domain": t.domain})
    domains = []
    for d in schema.DOMAINS:
        members = [f"{sch}.{t.name}" for t in schema.TABLES if t.domain == d["id"]]
        domains.append({**d, "tables": members, "layers": ["lakebase"], "store": "lakebase", "table_count": len(members),
                        "row_count": sum(int(counts.get(m.split(".", 1)[1], 0)) for m in members)})
    total_rows = sum(int(v) for v in counts.values())
    return {
        **snap.envelope(), "catalog": s.uc_catalog, "schemas": [],
        "lakebase": {"schema": sch, "tier": snap.source, "tables": tables},
        "totals": {"uc_tables": 0, "lakebase_tables": len(tables), "uc_rows": 0, "lakebase_rows": total_rows},
        "domains": domains, "relationships": relationships(sch),
        "architecture": architecture(sch, len(tables), total_rows, s.uc_catalog),
    }
