""""Where it runs" — deep links to every workspace object this deployment uses, built at request time from the
injected configuration (never hard-coded ids or hosts). A failed lookup drops that item; the panel never fails."""
from __future__ import annotations

import os

from backend.core.config import get_settings, workspace_host
from backend.notify import dispatcher


def resources() -> dict:
    s = get_settings()
    host = workspace_host()

    def url(path: str) -> str | None:
        return f"{host}{path}" if host else None

    groups = []
    app_name = os.environ.get("DATABRICKS_APP_NAME") or s.app_name
    groups.append({"title": "Databricks App", "items": [
        {"label": "App", "value": app_name, "url": url(f"/apps/{app_name}")},
    ]})
    if s.lakebase_project:
        groups.append({"title": "Lakebase (operational store)", "items": [
            {"label": "Project", "value": s.lakebase_project, "url": url(f"/lakebase/projects/{s.lakebase_project}")},
            {"label": "Branch · endpoint", "value": f"{s.lakebase_branch} · {s.lakebase_endpoint}",
             "url": url(f"/lakebase/projects/{s.lakebase_project}/branches/{s.lakebase_branch}")},
            {"label": "Database · schema", "value": f"{s.lakebase_database} · {s.app_schema}", "url": None},
        ]})
    if s.uc_catalog:
        groups.append({"title": "Unity Catalog", "items": [
            {"label": "Lakebase database registered as catalog", "value": f"{s.uc_catalog}.{s.app_schema}",
             "url": url(f"/explore/data/{s.uc_catalog}/{s.app_schema}")},
            {"label": "Dispatch view the alerts read", "value": f"{s.uc_catalog}.{s.app_schema}.v_email_dispatch",
             "url": url(f"/explore/data/{s.uc_catalog}/{s.app_schema}/v_email_dispatch")},
        ]})
    email_items = []
    if s.warehouse_id:
        email_items.append({"label": "SQL warehouse", "value": s.warehouse_id, "url": url(f"/sql/warehouses/{s.warehouse_id}")})
    try:
        for a in dispatcher.status()["alerts"]:
            if a.get("alert_id"):
                email_items.append({"label": a["title"], "value": a["alert_id"], "url": a.get("url")})
            if a.get("query_id"):
                email_items.append({"label": f"{a['title']} — query", "value": a["query_id"],
                                    "url": url(f"/sql/editor/{a['query_id']}")})
    except Exception:  # noqa: BLE001
        pass
    email_items.append({"label": "Email job runs (one-time runs)", "value": "Job runs",
                        "url": url("/jobs/runs")})
    groups.append({"title": "Email channel (Databricks SQL alerts)", "items": email_items})
    return {"groups": groups}
