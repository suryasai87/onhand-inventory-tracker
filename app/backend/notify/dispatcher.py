"""Email dispatcher: Lakebase outbox → Databricks SQL alert → the responsible person's inbox.

Mechanism (proven live, 2026-12-09):

* The app's Lakebase database is registered in Unity Catalog (``OIT_UC_CATALOG``), so the SQL warehouse can read
  ``v_email_dispatch`` — the rows of the batch being dispatched (status ``DISPATCHING``).
* The app service principal owns one saved query + SQL alert per channel group (``stock``, ``replenishment``):
  condition ``items > 0``, custom subject/body with ``{{QUERY_RESULT_TABLE}}``, ``seconds_to_retrigger = 1`` so a
  still-TRIGGERED alert emails again on the next batch.
* Per batch (one recipient) a **one-time job run** (``POST /api/2.2/jobs/runs/submit``) evaluates that alert with
  ``sql_task.alert.subscriptions = [{user_name: <recipient>}]``. Databricks evaluates the query, the alert triggers
  and Databricks emails the recipient the rendered table (~13 s end to end).

One worker thread per channel group, each holding a Postgres advisory lock for the duration of a batch, so exactly
one batch per group is DISPATCHING at a time (the alert's query sees only that batch). Every Databricks call is
plain REST through the SDK's api_client, so no SDK model classes are needed.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import threading
import time
import uuid
from typing import Any

from psycopg.types.json import Jsonb

from backend.core import lakebase, migrations
from backend.core.config import app_url, get_settings, workspace_client, workspace_host
from backend.core.jsonutil import clean
from backend.notify import delivery, templates as T

log = logging.getLogger("oit.dispatch")

GROUPS = (T.STOCK_GROUP, T.REPLENISHMENT_GROUP)
LOCK_BASE = 7_420_262_000
POLL_S = 2.0
RUN_TIMEOUT_S = 240
MAX_ATTEMPTS = 3
ENSURE_RETRY_S = 120
TEMPLATE_VERSION = 3

_state: dict[str, Any] = {"ready": False, "last_error": None, "last_dispatch_at": None, "objects": {}, "ensured_at": 0.0,
                          "started": False, "app_url": None}
_state_lock = threading.Lock()
_ws_users: dict[str, tuple[bool | None, float]] = {}


# ---------------------------------------------------------------------------------------------- settings

def load_settings(conn) -> dict:
    row = lakebase.fetch_all(conn, "SELECT value FROM app_setting WHERE key = 'delivery'")
    return delivery.merged_settings(row[0]["value"] if row else None, get_settings().deployer)


def status() -> dict:
    with _state_lock:
        objs = dict(_state["objects"])
        out = {"ready": bool(_state["ready"]), "last_error": _state["last_error"],
               "last_dispatch_at": clean(_state["last_dispatch_at"]),
               "channel": "DATABRICKS_SQL_ALERT" if _state["ready"] else "OUTBOX"}
    host = workspace_host()
    out["alerts"] = [{"key": g, "title": f"{get_settings().app_name} · {T.ALERT_TITLES[g]}",
                      "alert_id": (objs.get(g) or {}).get("alert_id"), "query_id": (objs.get(g) or {}).get("query_id"),
                      "url": (f"{host}/sql/alerts/{objs[g]['alert_id']}" if host and (objs.get(g) or {}).get("alert_id")
                              else None)} for g in GROUPS]
    out["warehouse_id"] = get_settings().warehouse_id or None
    return out


# ---------------------------------------------------------------------------------------------- Databricks objects

def _api(method: str, path: str, body: dict | None = None, query: dict | None = None) -> dict:
    res = workspace_client().api_client.do(method, path, body=body, query=query,
                                           headers={"Accept": "application/json", "Content-Type": "application/json"})
    return res if isinstance(res, dict) else {}


def _spec(group: str) -> dict:
    s = get_settings()
    url = app_url()
    return {
        "query_name": f"{s.app_name} · {T.ALERT_TITLES[group]} (dispatch query)",
        "alert_name": f"{s.app_name} · {T.ALERT_TITLES[group]}",
        "query_text": T.alert_query(group, s.uc_view("v_email_dispatch")),
        "subject": T.ALERT_SUBJECTS[group],
        "body": T.alert_body(group, url, s.company),
        "warehouse_id": s.warehouse_id,
    }


def _hash(spec: dict) -> str:
    return hashlib.sha256(json.dumps({**spec, "v": TEMPLATE_VERSION}, sort_keys=True).encode()).hexdigest()[:16]


def _alert_payload(spec: dict, query_id: str) -> dict:
    return {"display_name": spec["alert_name"], "query_id": query_id,
            "condition": {"op": "GREATER_THAN", "operand": {"column": {"name": "items"}},
                          "threshold": {"value": {"double_value": 0}}, "empty_result_state": "OK"},
            "custom_subject": spec["subject"], "custom_body": spec["body"], "notify_on_ok": False,
            "seconds_to_retrigger": 1}


def _create(spec: dict) -> dict:
    query = {"display_name": spec["query_name"], "warehouse_id": spec["warehouse_id"], "query_text": spec["query_text"],
             "description": "Rows of the email batch being dispatched by the On-hand Inventory Tracker (managed by the app)."}
    try:
        q = _api("POST", "/api/2.0/sql/queries", {"query": query})
    except Exception as exc:  # noqa: BLE001 — a principal without a home folder: use a shared folder
        folder = f"/Workspace/Shared/{get_settings().app_name}"
        log.info("query create in home folder failed (%s); retrying in %s", exc, folder)
        try:
            workspace_client().workspace.mkdirs(folder)
        except Exception:  # noqa: BLE001
            pass
        q = _api("POST", "/api/2.0/sql/queries", {"query": {**query, "parent_path": folder}})
    a = _api("POST", "/api/2.0/sql/alerts", {"alert": {**_alert_payload(spec, q["id"]),
                                                       **({"parent_path": q["parent_path"]} if q.get("parent_path") else {})}})
    return {"query_id": q["id"], "alert_id": a["id"]}


def _valid(obj: dict) -> bool:
    try:
        a = _api("GET", f"/api/2.0/sql/alerts/{obj['alert_id']}")
        q = _api("GET", f"/api/2.0/sql/queries/{obj['query_id']}")
    except Exception:  # noqa: BLE001
        return False
    return a.get("lifecycle_state", "ACTIVE") == "ACTIVE" and q.get("lifecycle_state", "ACTIVE") == "ACTIVE"


def _update(obj: dict, spec: dict) -> None:
    _api("PATCH", f"/api/2.0/sql/queries/{obj['query_id']}",
         {"update_mask": "display_name,query_text,warehouse_id",
          "query": {"display_name": spec["query_name"], "query_text": spec["query_text"],
                    "warehouse_id": spec["warehouse_id"]}})
    payload = _alert_payload(spec, obj["query_id"])
    _api("PATCH", f"/api/2.0/sql/alerts/{obj['alert_id']}",
         {"update_mask": "display_name,condition,custom_subject,custom_body,notify_on_ok,seconds_to_retrigger",
          "alert": {k: v for k, v in payload.items() if k != "query_id"}})


def ensure_objects(force: bool = False) -> dict:
    """Create / validate / update the saved queries + SQL alerts. Never raises; sets the ready state."""
    s = get_settings()
    with _state_lock:
        if not force and _state["ready"] and time.time() - _state["ensured_at"] < 600:
            return dict(_state["objects"])
    if not s.warehouse_id:
        _set(ready=False, last_error="no SQL warehouse configured (OIT_WAREHOUSE_ID)")
        return {}
    if not s.dispatch_enabled:
        _set(ready=False, last_error="email delivery disabled (OIT_DISPATCH_ENABLED=false)")
        return {}
    try:
        migrations.ensure()
        with lakebase.connection() as conn:
            row = lakebase.fetch_all(conn, "SELECT value FROM app_setting WHERE key = 'dispatch_objects'")
            stored = (row[0]["value"] if row else {}) or {}
            objects: dict[str, dict] = {}
            for g in GROUPS:
                spec = _spec(g)
                h = _hash(spec)
                obj = (stored.get("groups") or {}).get(g)
                if obj and _valid(obj):
                    if obj.get("hash") != h:
                        _update(obj, spec)
                        obj = {**obj, "hash": h}
                else:
                    obj = {**_create(spec), "hash": h}
                objects[g] = obj
            conn.execute("INSERT INTO app_setting (key, value, updated_by) VALUES ('dispatch_objects', %s, 'dispatcher') "
                         "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
                         (Jsonb({"groups": objects, "warehouse_id": s.warehouse_id}),))
        _set(ready=True, last_error=None, objects=objects, ensured_at=time.time(), app_url=app_url())
        return objects
    except Exception as exc:  # noqa: BLE001
        msg = f"{type(exc).__name__}: {str(getattr(exc, 'detail', exc))[:300]}"
        log.warning("dispatch objects not ready: %s", msg)
        _set(ready=False, last_error=msg, ensured_at=time.time())
        return {}


def _set(**kw: Any) -> None:
    with _state_lock:
        _state.update(kw)


# ---------------------------------------------------------------------------------------------- workspace users

def is_workspace_user(email: str) -> bool | None:
    e = (email or "").strip().lower()
    if not e or delivery.reserved(e):
        return False
    hit = _ws_users.get(e)
    if hit and time.time() - hit[1] < 600:
        return hit[0]
    try:
        res = _api("GET", "/api/2.0/preview/scim/v2/Users",
                   query={"filter": f'userName eq "{e.replace(chr(34), "")}"', "attributes": "userName", "count": 1})
        found: bool | None = bool(res.get("Resources"))
    except Exception:  # noqa: BLE001
        found = None
    _ws_users[e] = (found, time.time())
    return found


# ---------------------------------------------------------------------------------------------- one batch

def _submit_run(group: str, alert_id: str, to: str, batch_id: str) -> str:
    s = get_settings()
    body = {"run_name": f"{s.app_name} · email · {group} · {batch_id}",
            "timeout_seconds": RUN_TIMEOUT_S,
            "tasks": [{"task_key": "send_email",
                       "sql_task": {"warehouse_id": s.warehouse_id,
                                    "alert": {"alert_id": alert_id, "subscriptions": [{"user_name": to}]}}}],
            "access_control_list": [{"group_name": "users", "permission_level": "CAN_VIEW"}]}
    try:
        res = _api("POST", "/api/2.2/jobs/runs/submit", body)
    except Exception as exc:  # noqa: BLE001 — retry without the view ACL (not allowed in every workspace)
        log.info("runs/submit with ACL failed (%s); retrying without", exc)
        body.pop("access_control_list")
        res = _api("POST", "/api/2.2/jobs/runs/submit", body)
    return str(res["run_id"])


def _wait_run(run_id: str) -> tuple[bool, str | None, str | None]:
    """(sent, error, run_page_url) — sent means the run SUCCEEDED and the alert TRIGGERED."""
    deadline = time.time() + RUN_TIMEOUT_S + 30
    url = None
    while time.time() < deadline:
        run = _api("GET", "/api/2.2/jobs/runs/get", query={"run_id": run_id})
        url = run.get("run_page_url") or url
        st = run.get("state") or {}
        life = st.get("life_cycle_state")
        if life in ("TERMINATED", "SKIPPED", "INTERNAL_ERROR"):
            if st.get("result_state") != "SUCCESS":
                return False, f"job run {life} {st.get('result_state') or ''}: {st.get('state_message') or ''}".strip(), url
            tasks = run.get("tasks") or []
            task_run = str(tasks[0]["run_id"]) if tasks else run_id
            out = _api("GET", "/api/2.2/jobs/runs/get-output", query={"run_id": task_run})
            alert_state = ((out.get("sql_output") or {}).get("alert_output") or {}).get("alert_state")
            if alert_state == "TRIGGERED":
                return True, None, url
            return False, (f"the SQL alert evaluated {alert_state or 'without a state'} — the warehouse could not see "
                           "the batch rows (check the UC grants on the Lakebase catalog)"), url
        time.sleep(3)
    return False, f"job run {run_id} did not finish within {RUN_TIMEOUT_S + 30}s", url


def _sent_last_hour(conn) -> int:
    row = lakebase.fetch_all(conn, "SELECT count(DISTINCT batch_id) AS n FROM notification WHERE status = 'SENT' "
                                   "AND sent_at > now() - interval '1 hour'")
    return int(row[0]["n"] or 0) if row else 0


def dispatch_once(group: str) -> int:
    """Settle due PENDING emails of one group: simulate the undeliverable ones, send ONE recipient batch for real.
    Returns the number of notifications settled (0 = nothing to do)."""
    s = get_settings()
    with lakebase.connection(timeout=5.0) as conn:
        got = conn.execute("SELECT pg_try_advisory_lock(%s)", (LOCK_BASE + GROUPS.index(group),)).fetchone()[0]
        if not got:
            return 0
        try:
            # we hold the group lock, so anything still DISPATCHING is a leftover of a crashed batch
            conn.execute("UPDATE notification SET status = 'PENDING' WHERE status = 'DISPATCHING' AND channel_group = %s",
                         (group,))
            cfg = load_settings(conn)
            due = lakebase.fetch_all(conn, """
                SELECT notification_id, kind, intended_recipient, attempts FROM notification
                WHERE status = 'PENDING' AND channel_group = %s AND dispatch_after <= now()
                  AND created_at <= now() - make_interval(secs => %s)
                ORDER BY created_at LIMIT 100""", (group, int(cfg["coalesce_seconds"])))
            if not due:
                return 0
            with _state_lock:
                ready, not_ready = bool(_state["ready"]), _state["last_error"]
            sent_hour = _sent_last_hour(conn)
            simulated: list[tuple[str, str]] = []
            batches: dict[str, list[str]] = {}
            reasons: dict[str, str | None] = {}
            for n in due:
                d = delivery.decide(kind=n["kind"], intended=n["intended_recipient"], mode=cfg["mode"],
                                    redirect_to=cfg.get("redirect_to"), dispatch_enabled=s.dispatch_enabled, ready=ready,
                                    not_ready_reason=not_ready, is_workspace_user=is_workspace_user,
                                    sent_last_hour=sent_hour, rate_limit_per_hour=int(cfg["rate_limit_per_hour"]))
                if d.real:
                    batches.setdefault(d.deliver_to, []).append(n["notification_id"])  # type: ignore[arg-type]
                    reasons[n["notification_id"]] = d.reason
                else:
                    simulated.append((n["notification_id"], d.reason or "not delivered"))
            for nid, reason in simulated:
                conn.execute("UPDATE notification SET status = 'SIMULATED', channel = 'OUTBOX', reason = %s, "
                             "sent_at = now() WHERE notification_id = %s AND status = 'PENDING'", (reason, nid))
            settled = len(simulated)
            if simulated:
                conn.execute("INSERT INTO activity_event (kind, title, detail, actor, severity, entity) VALUES "
                             "('email.simulated', %s, %s, 'dispatcher', 'warning', 'notification')",
                             (f"{len(simulated)} email(s) kept in the outbox", simulated[0][1]))
            if not batches:
                return settled
            to, ids = next(iter(batches.items()))
            batch_id = f"B-{dt.datetime.now(dt.timezone.utc).strftime('%m%d%H%M%S')}-{uuid.uuid4().hex[:4]}"
            with conn.transaction():
                for nid in ids:
                    conn.execute("UPDATE notification SET status = 'DISPATCHING', channel = 'DATABRICKS_SQL_ALERT', "
                                 "delivered_to = %s, reason = %s, batch_id = %s, attempts = attempts + 1, error = NULL "
                                 "WHERE notification_id = %s", (to, reasons.get(nid), batch_id, nid))
            alert_id = (_state["objects"].get(group) or {}).get("alert_id")
            run_id, url, err, ok = None, None, None, False
            try:
                if not alert_id:
                    raise RuntimeError("no SQL alert for this group")
                run_id = _submit_run(group, alert_id, to, batch_id)
                conn.execute("UPDATE notification SET job_run_id = %s WHERE batch_id = %s", (run_id, batch_id))
                ok, err, url = _wait_run(run_id)
            except Exception as exc:  # noqa: BLE001
                err = f"{type(exc).__name__}: {str(exc)[:300]}"
            if ok:
                conn.execute("UPDATE notification SET status = 'SENT', sent_at = now(), job_run_id = %s, run_url = %s "
                             "WHERE batch_id = %s", (run_id, url, batch_id))
                conn.execute("INSERT INTO activity_event (kind, title, detail, actor, severity, entity, entity_id) VALUES "
                             "('email.sent', %s, %s, 'dispatcher', 'success', 'notification', %s)",
                             (f"Email sent to {to}", f"{len(ids)} row(s) via Databricks SQL alert · job run {run_id}",
                              ids[0]))
                _set(last_dispatch_at=dt.datetime.now(dt.timezone.utc), last_error=None)
            else:
                log.warning("batch %s to %s failed: %s", batch_id, to, err)
                conn.execute("""
                    UPDATE notification SET error = %s, job_run_id = %s, run_url = %s,
                        status = CASE WHEN attempts >= %s THEN 'FAILED' ELSE 'PENDING' END,
                        dispatch_after = now() + make_interval(secs => 60 * attempts),
                        sent_at = CASE WHEN attempts >= %s THEN now() END
                    WHERE batch_id = %s""", (err, run_id, url, MAX_ATTEMPTS, MAX_ATTEMPTS, batch_id))
                _set(last_error=err)
            return settled + len(ids)
        finally:
            conn.execute("SELECT pg_advisory_unlock(%s)", (LOCK_BASE + GROUPS.index(group),))


# ---------------------------------------------------------------------------------------------- threads

def _worker(group: str) -> None:
    from backend.inventory import snapshot

    while True:
        try:
            with _state_lock:
                stale = not _state["ready"] and time.time() - _state["ensured_at"] > ENSURE_RETRY_S
            if stale:
                ensure_objects(force=True)
            if migrations.state().get("status") == "ok":
                n = dispatch_once(group)
                if n:
                    snapshot.invalidate()
                    continue
        except Exception as exc:  # noqa: BLE001 — the worker must never die
            log.info("dispatch worker %s: %s", group, getattr(exc, "detail", exc))
        time.sleep(POLL_S)


def start() -> None:
    with _state_lock:
        if _state["started"]:
            return
        _state["started"] = True
    for g in GROUPS:
        threading.Thread(target=_worker, args=(g,), name=f"oit-dispatch-{g}", daemon=True).start()


def kick_test(actor_email: str) -> str:
    """Queue a TEST email to the caller (delivered by the stock alert)."""
    s = get_settings()
    rows = {"row_event": "Test email", "row_site": "–", "row_material": "–", "row_stock": "–", "row_threshold": "–",
            "row_cover": "–", "row_request": "No action needed", "row_link": T.link(app_url(), "/notifications")}
    subject = "[Test] On-hand Inventory Tracker email delivery"
    body = T.body_html("TEST", subject, rows, None, actor_email, s.company,
                       note="This is a test of the Databricks SQL alert email channel.")
    with lakebase.connection() as conn:
        row = lakebase.fetch_all(conn, """
            INSERT INTO notification (kind, channel_group, subject, body_html, intended_recipient, row_event, row_site,
                row_material, row_stock, row_threshold, row_cover, row_request, row_link)
            VALUES ('TEST', 'stock', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING notification_id""",
                                 (subject, body, actor_email, *[rows[k] for k in ("row_event", "row_site", "row_material",
                                                                                   "row_stock", "row_threshold", "row_cover",
                                                                                   "row_request", "row_link")]))
        conn.execute("INSERT INTO activity_event (kind, title, detail, actor, severity, entity, entity_id) VALUES "
                     "('email.queued', %s, 'Test email', %s, 'info', 'notification', %s)",
                     (f"Test email {row[0]['notification_id']} queued", actor_email, row[0]["notification_id"]))
    return row[0]["notification_id"]
