"""All ``/api`` routes (contract: ``docs/API_CONTRACT.md`` + ``frontend/src/lib/types.ts``).

Reads go through ``snapshot.load()`` (Lakebase → warehouse over UC → synthetic) and never 5xx. Writes go through
``inventory.service`` / ``admin_ops`` / ``platform.admins`` (Lakebase only) and answer typed errors.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field

from backend import __version__
from backend.core import lakebase, migrations, roles
from backend.core.breakers import BREAKERS
from backend.core.config import app_url, get_settings
from backend.core.errors import Forbidden, NotFound, StoreUnavailable
from backend.core.identity import Actor, current_actor
from backend.inventory import admin_ops, background, generator, service, snapshot, views
from backend.notify import dispatcher
from backend.platform import admins, data_model, resources

log = logging.getLogger("oit.api")
router = APIRouter(prefix="/api")


class Body(BaseModel):
    model_config = ConfigDict(extra="ignore")


class MovementIn(Body):
    site_id: str = Field(min_length=1, max_length=40)
    material_id: str = Field(min_length=1, max_length=40)
    movement_type: Literal["GOODS_ISSUE", "GOODS_RECEIPT", "ADJUSTMENT", "CYCLE_COUNT"]
    qty: float
    reference: str | None = Field(default=None, max_length=300)
    note: str | None = Field(default=None, max_length=1000)


class ThresholdIn(Body):
    safety_stock: float
    reorder_point: float
    max_level: float
    min_order_qty: float
    order_multiple: float
    lead_time_days: int
    replenishment_mode: Literal["AUTO_SUBMIT", "SUGGEST", "NOTIFY_ONLY"]
    reason: str = ""


class NoteIn(Body):
    note: str | None = Field(default=None, max_length=1000)


class VersionNoteIn(Body):
    version: int | None = None
    note: str | None = Field(default=None, max_length=1000)


class RequestIn(Body):
    site_id: str = Field(min_length=1, max_length=40)
    material_id: str = Field(min_length=1, max_length=40)
    qty: float
    need_by_date: dt.date | None = None
    note: str | None = Field(default=None, max_length=1000)
    alert_id: str | None = Field(default=None, max_length=40)
    submit: bool = False


class ReceiveIn(Body):
    received_qty: float | None = None


class AssignmentIn(Body):
    site_id: str
    category: str | None = None
    responsibility: Literal["ALERT_OWNER", "APPROVER", "ESCALATION"]
    contact_id: str
    reason: str = ""


class ContactIn(Body):
    full_name: str = Field(max_length=120)
    email: str = Field(max_length=254)
    title: str = Field(max_length=120)
    phone: str | None = Field(default=None, max_length=40)
    active: bool = True


class DeliveryIn(Body):
    mode: Literal["redirect", "direct", "off"]
    redirect_to: str | None = None
    rate_limit_per_hour: int = 30
    coalesce_seconds: int = 5
    simulator_enabled: bool = False
    simulator_interval_s: int = 45
    reason: str = ""


class AdminIn(Body):
    email: str = Field(max_length=254)
    reason: str = ""


class ReasonIn(Body):
    reason: str = ""


def _snap() -> snapshot.Snapshot:
    return snapshot.load()


# ---------------------------------------------------------------------------------------------- health / me

@router.get("/health")
def health() -> dict:
    s = get_settings()
    lb: dict[str, Any] = {"ok": False, "latency_ms": None, "error": None}
    if s.lakebase_project and s.force_tier in (None, "lakebase"):
        try:
            lb.update(ok=True, latency_ms=round(lakebase.ping(), 1))
        except Exception as exc:  # noqa: BLE001
            lb["error"] = str(getattr(exc, "detail", exc))[:200]
    else:
        lb["error"] = "not configured"
    wh = {"ok": None if not BREAKERS["warehouse"].last_error else False, "error": BREAKERS["warehouse"].last_error}
    snap = _snap()
    mig = migrations.state()
    d = dispatcher.status()
    return {"status": "ok" if lb["ok"] and mig.get("status") == "ok" else "degraded", "version": __version__,
            "lakebase": lb, "warehouse": wh, "migrations": {"status": mig.get("status"), "error": mig.get("error")},
            "seeded": bool(snap.rows("site")) and snap.source != "synthetic",
            "dispatcher": {"ready": d["ready"], "last_error": d["last_error"]}, "tier": snap.source}


@router.get("/me")
def me(actor: Actor = Depends(current_actor)) -> dict:
    snap = _snap()
    ix = views.Index(snap)
    resp = []
    for (site_id, cat, r), cid in ix.routing.items():
        c = ix.contacts.get(cid)
        if c and c["email"] == actor.email:
            resp.append({"site_id": site_id, "site_name": ix.sites.get(site_id, {}).get("name", site_id),
                         "category": None if cat == "*" else cat, "responsibility": r})
    return {"email": actor.email, "display_name": actor.display_name, "is_admin": roles.is_admin(actor.email),
            "admin_source": roles.admin_source(actor.email), "responsibilities": resp,
            "on_databricks_apps": get_settings().on_databricks_apps, "version": __version__, "app_url": app_url()}


# ---------------------------------------------------------------------------------------------- reads

def _dispatch_view(snap: snapshot.Snapshot) -> dict:
    ix = views.Index(snap)
    from backend.notify import delivery

    cfg = delivery.merged_settings(ix.settings.get("delivery"), get_settings().deployer)
    d = dispatcher.status()
    return {"mode": cfg["mode"], "redirect_to": cfg.get("redirect_to"), "ready": d["ready"], "channel": d["channel"],
            "last_error": d["last_error"], "last_dispatch_at": d["last_dispatch_at"]}


@router.get("/overview")
def overview() -> dict:
    snap = _snap()
    return views.overview_view(snap, _dispatch_view(snap))


@router.get("/positions")
def positions(site_id: str | None = None, category: str | None = None, status: str | None = None,
              q: str | None = None) -> dict:
    return views.positions_view(_snap(), site_id, category, status, q)


@router.get("/positions/{site_id}/{material_id}")
def position(site_id: str, material_id: str, actor: Actor = Depends(current_actor)) -> dict:
    out = views.position_detail(_snap(), site_id, material_id, actor.email, roles.is_admin(actor.email))
    if out is None:
        raise NotFound(f"no inventory position {site_id} / {material_id}")
    return out


@router.get("/alerts")
def alerts(status: str | None = "open", site_id: str | None = None) -> dict:
    return views.alerts_view(_snap(), status, site_id)


@router.get("/requests/draft")
def request_draft(site_id: str | None = None, material_id: str | None = None, alert_id: str | None = None) -> dict:
    out = views.request_draft(_snap(), site_id, material_id, alert_id)
    if out is None:
        raise NotFound("no position matches the site / material / alert given")
    return out


@router.get("/requests")
def requests(status: str | None = "open", site_id: str | None = None, actor: Actor = Depends(current_actor)) -> dict:
    return views.requests_view(_snap(), status, site_id, actor.email, roles.is_admin(actor.email))


@router.get("/notifications")
def notifications(status: str | None = None, kind: str | None = None, limit: int = Query(200, ge=1, le=500)) -> dict:
    return views.notifications_view(_snap(), status, kind, limit)


@router.get("/notifications/{notification_id}")
def notification(notification_id: str) -> dict:
    snap = _snap()
    ix = views.Index(snap)
    n = next((x for x in ix.notifications if x["notification_id"] == notification_id), None)
    body = None
    if snap.source == "lakebase":
        try:
            with lakebase.connection(timeout=5.0) as conn:
                rows = lakebase.fetch_all(conn, "SELECT * FROM notification WHERE notification_id = %s", (notification_id,))
            if rows:
                n = snapshot.normalise("notification", rows)[0]
                body = rows[0].get("body_html")
        except Exception:  # noqa: BLE001 — fall back to the snapshot row
            pass
    if n is None:
        raise NotFound(f"email {notification_id} not found")
    if body is None:
        body = n.get("body_html") or f"<p>{n.get('subject', '')}</p>"
    return {**snap.envelope(), "notification": ix.notification_row(n), "body_html": body}


@router.get("/scenarios")
def scenarios() -> dict:
    snap = _snap()
    return {**snap.envelope(), "rows": _scenarios(snap)}


def _scenarios(snap: snapshot.Snapshot) -> list[dict]:
    ix = views.Index(snap)
    rows = ix.rows()
    out = []
    for sc in generator.SCENARIOS:
        if sc["site_id"] not in ix.sites:
            continue
        out.append({"scenario_id": sc["scenario_id"], "title": sc["title"], "description": sc["description"],
                    "site_id": sc["site_id"], "site_name": ix.sites[sc["site_id"]]["name"],
                    "lines": generator.scenario_lines(sc, rows)})
    return out


@router.get("/routing")
def routing() -> dict:
    snap = _snap()
    ix = views.Index(snap)
    wu = {}
    for c in ix.contacts.values():
        try:
            wu[c["email"]] = dispatcher.is_workspace_user(c["email"]) if snap.source != "synthetic" else None
        except Exception:  # noqa: BLE001
            wu[c["email"]] = None
    return views.routing_view(snap, wu)


@router.get("/settings/delivery")
def delivery_settings() -> dict:
    snap = _snap()
    ix = views.Index(snap)
    from backend.notify import delivery

    cfg = delivery.merged_settings(ix.settings.get("delivery"), get_settings().deployer)
    d = dispatcher.status()
    sent_hour = sum(1 for n in ix.notifications if n["status"] == "SENT" and n.get("sent_at")
                    and n["sent_at"] >= snap.as_of - dt.timedelta(hours=1))
    bg = background.public_state()
    return {**snap.envelope(), "mode": cfg["mode"], "redirect_to": cfg.get("redirect_to"),
            "rate_limit_per_hour": cfg["rate_limit_per_hour"], "coalesce_seconds": cfg["coalesce_seconds"],
            "dispatcher": {"ready": d["ready"], "channel": d["channel"], "warehouse_id": d["warehouse_id"],
                           "alerts": d["alerts"], "last_error": d["last_error"], "last_dispatch_at": d["last_dispatch_at"],
                           "sent_last_hour": sent_hour},
            "simulator": {"enabled": bool(cfg["simulator_enabled"]), "interval_s": int(cfg["simulator_interval_s"]),
                          "last_tick_at": bg["sim_last_at"]},
            "sweep": bg["sweep"]}


@router.get("/admins")
def list_admins(actor: Actor = Depends(current_actor)) -> dict:
    if not roles.is_admin(actor.email):
        raise Forbidden("only app admins can see the admin list")
    return {**_snap().envelope(), "admins": admins.admin_rows()}


@router.get("/directory/workspace-users")
def workspace_users(q: str = "", actor: Actor = Depends(current_actor)) -> dict:
    if not roles.is_admin(actor.email):
        raise Forbidden("only app admins can search the directory")
    return admins.search_users(q)


@router.get("/audit")
def audit(limit: int = Query(200, ge=1, le=1000)) -> dict:
    snap = _snap()
    rows: list[dict] = []
    if snap.source == "lakebase":
        try:
            with lakebase.connection(timeout=5.0) as conn:
                raw = lakebase.fetch_all(conn, "SELECT * FROM audit_event ORDER BY occurred_at DESC LIMIT %s", (limit,))
            for r in snapshot.normalise("audit_event", raw):
                rows.append({"event_id": str(r["event_id"]), "at": views.iso(r["occurred_at"]), "actor": r["actor"],
                             "action": r["action"], "entity": r["entity"], "entity_id": r.get("entity_id"),
                             "reason": r.get("reason"), "before": views.iso(r.get("before_value")),
                             "after": views.iso(r.get("after_value"))})
        except Exception:  # noqa: BLE001
            pass
    return {**snap.envelope(), "rows": rows}


@router.get("/data-model")
def get_data_model() -> dict:
    snap = _snap()
    counts = None
    if snap.source == "lakebase":
        try:
            from backend.inventory import schema as sch

            union = " UNION ALL ".join(f"SELECT '{t.name}' AS t, count(*) AS n FROM {t.name}" for t in sch.TABLES)
            with lakebase.connection(timeout=5.0) as conn:
                counts = {r["t"]: int(r["n"]) for r in lakebase.fetch_all(conn, union)}
        except Exception:  # noqa: BLE001
            counts = None
    return data_model.data_model(snap, counts)


@router.get("/platform/resources")
def platform_resources() -> dict:
    try:
        return resources.resources()
    except Exception:  # noqa: BLE001
        return {"groups": []}


# ---------------------------------------------------------------------------------------------- writes

@router.post("/movements")
def post_movement(body: MovementIn, actor: Actor = Depends(current_actor)) -> dict:
    return service.post_movement(actor, body.site_id, body.material_id, body.movement_type, body.qty, body.reference,
                                 body.note)


@router.post("/scenarios/{scenario_id}/run")
def run_scenario(scenario_id: str, actor: Actor = Depends(current_actor)) -> dict:
    sc = next((s for s in generator.SCENARIOS if s["scenario_id"] == scenario_id), None)
    if sc is None:
        raise NotFound(f"scenario {scenario_id} not found")
    snap = snapshot.load(use_cache=False)
    if snap.source != "lakebase":
        raise StoreUnavailable("scenarios write to Lakebase, which is not answering right now")
    lines = generator.scenario_lines(sc, views.Index(snap).rows())
    return service.run_scenario(actor, sc, lines)


@router.put("/thresholds/{site_id}/{material_id}")
def put_threshold(site_id: str, material_id: str, body: ThresholdIn, actor: Actor = Depends(current_actor)) -> dict:
    return service.update_threshold(actor, site_id, material_id, body.model_dump())


@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge(alert_id: str, body: NoteIn | None = None, actor: Actor = Depends(current_actor)) -> dict:
    service.acknowledge_alert(actor, alert_id, body.note if body else None)
    snap = snapshot.load(use_cache=False)
    ix = views.Index(snap)
    a = ix.alerts_by_id.get(alert_id)
    return {"alert": ix.alert_row(a) if a else None}


def _request_payload(request_id: str, actor: Actor, events: list[dict]) -> dict:
    snap = snapshot.load(use_cache=False)
    ix = views.Index(snap)
    r = ix.requests_by_id.get(request_id)
    return {"request": ix.request_row(r, actor.email, roles.is_admin(actor.email)) if r else None, "events": events}


@router.post("/requests")
def create_request(body: RequestIn, actor: Actor = Depends(current_actor)) -> dict:
    res = service.create_request(actor, body.model_dump())
    return _request_payload(res["request_id"], actor, res["events"])


@router.post("/requests/{request_id}/submit")
def submit_request(request_id: str, body: VersionNoteIn | None = None, actor: Actor = Depends(current_actor)) -> dict:
    res = service.submit_request(actor, request_id, body.version if body else None)
    return _request_payload(request_id, actor, res["events"])


@router.post("/requests/{request_id}/approve")
def approve_request(request_id: str, body: VersionNoteIn | None = None, actor: Actor = Depends(current_actor)) -> dict:
    res = service.approve_request(actor, request_id, body.version if body else None, body.note if body else None)
    return _request_payload(request_id, actor, res["events"])


@router.post("/requests/{request_id}/reject")
def reject_request(request_id: str, body: VersionNoteIn, actor: Actor = Depends(current_actor)) -> dict:
    res = service.reject_request(actor, request_id, body.version, body.note)
    return _request_payload(request_id, actor, res["events"])


@router.post("/requests/{request_id}/cancel")
def cancel_request(request_id: str, body: VersionNoteIn, actor: Actor = Depends(current_actor)) -> dict:
    res = service.cancel_request(actor, request_id, body.version, body.note)
    return _request_payload(request_id, actor, res["events"])


@router.post("/requests/{request_id}/receive")
def receive_request(request_id: str, body: ReceiveIn | None = None, actor: Actor = Depends(current_actor)) -> dict:
    res = service.receive_request(actor, request_id, body.received_qty if body else None)
    payload = _request_payload(request_id, actor, res["events"])
    return {**res, "request": payload["request"]}


@router.post("/notifications/test")
def test_email(actor: Actor = Depends(current_actor)) -> dict:
    service.check_writable(actor)
    migrations.ensure()
    try:
        nid = dispatcher.kick_test(actor.email)
    except Exception as exc:  # noqa: BLE001
        from backend.core.errors import classify_store_error

        raise classify_store_error(exc) from exc
    snapshot.invalidate()
    return _notification_payload(nid)


def _notification_payload(nid: str) -> dict:
    snap = snapshot.load(use_cache=False)
    ix = views.Index(snap)
    n = next((x for x in ix.notifications if x["notification_id"] == nid), None)
    return {"notification": ix.notification_row(n) if n else None}


@router.post("/notifications/{notification_id}/retry")
def retry_email(notification_id: str, actor: Actor = Depends(current_actor)) -> dict:
    with service.write_tx(actor) as ctx:
        roles.require_admin(actor)
        row = service.one(ctx.conn, "UPDATE notification SET status = 'PENDING', attempts = 0, error = NULL, "
                                    "dispatch_after = now() WHERE notification_id = %s AND status IN ('FAILED', 'SIMULATED') "
                                    "AND channel <> 'SEED' RETURNING notification_id", (notification_id,))
        if row is None:
            raise NotFound(f"no failed or simulated email {notification_id} to retry")
        service.add_event(ctx, "email.retry", f"Email {notification_id} queued again", None, "info", "notification",
                          notification_id)
    return _notification_payload(notification_id)


@router.put("/routing")
def put_routing(body: AssignmentIn, actor: Actor = Depends(current_actor)) -> dict:
    admin_ops.set_assignment(actor, body.model_dump())
    snapshot.invalidate()
    return routing()


@router.post("/contacts")
def post_contact(body: ContactIn, actor: Actor = Depends(current_actor)) -> dict:
    cid = admin_ops.create_contact(actor, body.model_dump())
    return {"contact": _contact(cid)}


@router.put("/contacts/{contact_id}")
def put_contact(contact_id: str, body: ContactIn, actor: Actor = Depends(current_actor)) -> dict:
    admin_ops.update_contact(actor, contact_id, body.model_dump())
    return {"contact": _contact(contact_id)}


def _contact(cid: str) -> dict | None:
    out = routing()
    return next((c for c in out["contacts"] if c["contact_id"] == cid), None)


@router.put("/settings/delivery")
def put_delivery(body: DeliveryIn, actor: Actor = Depends(current_actor)) -> dict:
    admin_ops.update_delivery(actor, body.model_dump())
    snapshot.invalidate()
    return delivery_settings()


@router.post("/assess")
def assess_now(actor: Actor = Depends(current_actor)) -> dict:
    service.check_writable(actor)
    if not roles.is_admin(actor.email):
        raise Forbidden("only app admins can run the assessment")
    res = service.sweep(actor.email)
    return {"assessed": res["assessed"], "events": res["events"]}


@router.post("/demo/reset")
def demo_reset(body: ReasonIn, actor: Actor = Depends(current_actor)) -> dict:
    counts = admin_ops.reset_demo(actor, body.reason)
    snapshot.invalidate()
    return {"ok": True, "counts": counts}


@router.post("/admins")
def grant_admin(body: AdminIn, actor: Actor = Depends(current_actor)) -> dict:
    admins.grant(actor, body.email, body.reason)
    return {**_snap().envelope(), "admins": admins.admin_rows()}


@router.delete("/admins/{email}")
def revoke_admin(email: str, reason: str = "", actor: Actor = Depends(current_actor)) -> dict:
    admins.revoke(actor, email, reason)
    return {**_snap().envelope(), "admins": admins.admin_rows()}
