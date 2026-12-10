"""Governed writes — always Lakebase, one transaction each, re-assessing every position they touch.

Order of checks (so a client sees the most fundamental problem first): 400 validation (routers + here, before any
I/O) → 503 store / kiosk → 403 role → 404 → 409 (conflict, stale version, already open). Every write that changes
stock runs ``assess_position`` in the same transaction: open / escalate / resolve the alert, queue the emails to
the respective people, and draft or submit the replenishment request according to the threshold's mode.
"""
from __future__ import annotations

import datetime as dt
import logging
import math
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Iterator

from psycopg.types.json import Jsonb

from backend.core import lakebase, migrations, roles
from backend.core.config import app_url, get_settings
from backend.core.errors import AppError, Conflict, Forbidden, NotFound, StoreUnavailable, ValidationFailed, classify_store_error
from backend.core.identity import Actor
from backend.core.jsonutil import clean
from backend.inventory import rules, snapshot
from backend.inventory.schema import OPEN_REQUEST_STATUSES, REPLENISHMENT_MODES
from backend.notify import templates as T

log = logging.getLogger("oit.service")
TRACKER = "tracker (auto)"
MOVEMENT_LABEL = {"GOODS_ISSUE": "Goods issue", "GOODS_RECEIPT": "Goods receipt", "ADJUSTMENT": "Write-off",
                  "CYCLE_COUNT": "Cycle count"}


@dataclass
class Ctx:
    conn: Any
    actor: str
    events: list[dict] = field(default_factory=list)
    touched: set[tuple[str, str]] = field(default_factory=set)
    queued: list[str] = field(default_factory=list)


def q(conn, sql: str, params: Any = None) -> list[dict]:
    return lakebase.fetch_all(conn, sql, params)


def one(conn, sql: str, params: Any = None) -> dict | None:
    rows = q(conn, sql, params)
    return rows[0] if rows else None


def check_writable(actor: Actor) -> None:
    s = get_settings()
    if s.kiosk:
        raise StoreUnavailable("this deployment is read-only (kiosk mode)", code="kiosk")
    if s.force_tier in ("warehouse", "synthetic") or not s.lakebase_project:
        raise StoreUnavailable("writes need Lakebase, which this deployment is not using", code="store_unavailable")
    if actor.anonymous:
        raise Forbidden("sign in to change data", code="unauthenticated")


@contextmanager
def write_tx(actor: Actor) -> Iterator[Ctx]:
    check_writable(actor)
    migrations.ensure()
    try:
        with lakebase.connection() as conn:
            with conn.transaction():
                ctx = Ctx(conn=conn, actor=actor.email)
                yield ctx
    except AppError:
        raise
    except Exception as exc:  # noqa: BLE001 — classify store errors (23505 → 409, 42P01 → 503, …)
        raise classify_store_error(exc) from exc
    finally:
        snapshot.invalidate()


# ---------------------------------------------------------------------------------------------- helpers

def add_event(ctx: Ctx, kind: str, title: str, detail: str | None, severity: str = "info", entity: str | None = None,
              entity_id: str | None = None, site_id: str | None = None, material_id: str | None = None,
              actor: str | None = None) -> None:
    row = one(ctx.conn, "INSERT INTO activity_event (kind, title, detail, actor, severity, entity, entity_id, site_id, "
                        "material_id) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING occurred_at",
              (kind, title, detail, actor or ctx.actor, severity, entity, entity_id, site_id, material_id))
    ctx.events.append({"at": clean(row["occurred_at"]) if row else None, "kind": kind, "title": title, "detail": detail,
                       "actor": actor or ctx.actor, "severity": severity, "entity": entity, "entity_id": entity_id,
                       "site_id": site_id, "material_id": material_id})


def audit(ctx: Ctx, action: str, entity: str, entity_id: str | None, reason: str | None, before: Any, after: Any) -> None:
    ctx.conn.execute("INSERT INTO audit_event (actor, action, entity, entity_id, reason, before_value, after_value) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                     (ctx.actor, action, entity, entity_id, reason,
                      Jsonb(clean(before)) if before is not None else None,
                      Jsonb(clean(after)) if after is not None else None))


def require_reason(reason: str | None) -> str:
    text = (reason or "").strip()
    if len(text) < 3:
        raise ValidationFailed("a reason is required (at least 3 characters)", code="reason_required")
    return text[:500]


def responsible(conn, site_id: str, category: str | None, responsibility: str) -> dict | None:
    return one(conn, "SELECT c.* FROM site_responsibility r JOIN contact c ON c.contact_id = r.contact_id "
                     "WHERE r.site_id = %s AND r.responsibility = %s AND r.category IN (%s, '*') AND c.active "
                     "ORDER BY (r.category = '*') LIMIT 1", (site_id, responsibility, category or "*"))


def position_ctx(conn, site_id: str, material_id: str, lock: bool = True) -> dict:
    pos = one(conn, "SELECT * FROM inventory_position WHERE site_id = %s AND material_id = %s"
              + (" FOR UPDATE" if lock else ""), (site_id, material_id))
    if pos is None:
        raise NotFound(f"no inventory position for {site_id} / {material_id}")
    th = one(conn, "SELECT * FROM inventory_threshold WHERE site_id = %s AND material_id = %s", (site_id, material_id))
    mat = one(conn, "SELECT * FROM material WHERE material_id = %s", (material_id,))
    site = one(conn, "SELECT * FROM site WHERE site_id = %s", (site_id,))
    if th is None or mat is None or site is None:
        raise NotFound(f"position {site_id} / {material_id} has no threshold or master data")
    adu = one(conn, "SELECT coalesce(sum(-qty), 0) / 28.0 AS adu FROM inventory_movement WHERE site_id = %s AND "
                    "material_id = %s AND movement_type = 'GOODS_ISSUE' AND created_at >= now() - interval '28 days'",
              (site_id, material_id))["adu"]
    req = one(conn, "SELECT * FROM replenishment_request WHERE site_id = %s AND material_id = %s AND status IN "
                    "('DRAFT', 'SUBMITTED', 'ORDERED') FOR UPDATE", (site_id, material_id))
    alert = one(conn, "SELECT * FROM inventory_alert WHERE site_id = %s AND material_id = %s AND status <> 'RESOLVED' "
                      "FOR UPDATE", (site_id, material_id))
    return {"pos": pos, "th": th, "mat": mat, "site": site, "adu": float(adu or 0), "req": req, "alert": alert}


def assessment_of(pc: dict, today: dt.date | None = None) -> rules.Assessment:
    p, t, req = pc["pos"], pc["th"], pc["req"]
    on_order = float(req["qty"]) if req and req["status"] == "ORDERED" else 0.0
    return rules.assess(on_hand=float(p["on_hand"]), allocated=float(p["allocated"]), on_order=on_order,
                        safety_stock=float(t["safety_stock"]), reorder_point=float(t["reorder_point"]),
                        max_level=float(t["max_level"]), min_order_qty=float(t["min_order_qty"]),
                        order_multiple=float(t["order_multiple"]), lead_time_days=int(t["lead_time_days"]),
                        adu=pc["adu"], today=today or dt.datetime.now(dt.timezone.utc).date(),
                        expected_receipt=req.get("expected_receipt_date") if req and req["status"] == "ORDERED" else None)


def request_text(req: dict | None, uom: str) -> str:
    if not req:
        return "Not raised yet - use the link to raise it"
    st = req["status"]
    if st == "DRAFT":
        return f"{req['request_id']} drafted for {T.qty(req['qty'], uom)} - review and submit"
    if st == "SUBMITTED":
        return f"{req['request_id']} awaiting approval ({T.qty(req['qty'], uom)})"
    if st == "ORDERED":
        eta = req.get("expected_receipt_date")
        return f"{req['request_id']} on order, PO {req.get('po_number') or '-'}" + (f", ETA {eta.isoformat()}" if eta else "")
    return f"{req['request_id']} {st}"


def queue_email(ctx: Ctx, kind: str, contact: dict | None, site: dict, mat: dict, rows: dict[str, str], subject: str,
                alert_id: str | None = None, request_id: str | None = None, note: str | None = None) -> str | None:
    if contact is None:
        add_event(ctx, "email.unrouted", f"No responsible person for {kind.replace('_', ' ').lower()}",
                  f"{mat['description']} at {site['name']}: assign one in Settings › Responsibility matrix", "warning",
                  "position", f"{site['site_id']}/{mat['material_id']}", site["site_id"], mat["material_id"])
        return None
    s = get_settings()
    body = T.body_html(kind, subject, rows, contact.get("full_name"), contact["email"], s.company, note)
    row = one(ctx.conn, """
        INSERT INTO notification (kind, channel_group, status, channel, subject, body_html, intended_recipient,
            intended_name, site_id, material_id, alert_id, request_id, row_event, row_site, row_material, row_stock,
            row_threshold, row_cover, row_request, row_link)
        VALUES (%(kind)s, %(group)s, 'PENDING', 'OUTBOX', %(subject)s, %(body)s, %(to)s, %(name)s, %(site)s, %(mat)s,
            %(alert)s, %(req)s, %(row_event)s, %(row_site)s, %(row_material)s, %(row_stock)s, %(row_threshold)s,
            %(row_cover)s, %(row_request)s, %(row_link)s)
        RETURNING notification_id""",
              {"kind": kind, "group": T.GROUP_OF[kind], "subject": subject, "body": body, "to": contact["email"],
               "name": contact.get("full_name"), "site": site["site_id"], "mat": mat["material_id"], "alert": alert_id,
               "req": request_id, **{k: rows.get(k, "") for k in ("row_event", "row_site", "row_material", "row_stock",
                                                                  "row_threshold", "row_cover", "row_request", "row_link")}})
    nid = row["notification_id"]
    ctx.queued.append(nid)
    add_event(ctx, "email.queued", f"Email {nid} queued for {contact.get('full_name') or contact['email']}", subject, "info",
              "notification", nid, site["site_id"], mat["material_id"])
    return nid


def _link(path: str) -> str:
    return T.link(app_url(), path)


def _insert_request(ctx: Ctx, pc: dict, *, qty: float, status: str, trigger: str, requested_by: str,
                    need_by: dt.date | None, alert_id: str | None, note: str | None, recommended: float) -> dict:
    mat = pc["mat"]
    try:
        return one(ctx.conn, """
            INSERT INTO replenishment_request (site_id, material_id, qty, recommended_qty, unit_cost, supplier_id,
                need_by_date, status, trigger, alert_id, requested_by, submitted_at, note, version)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, CASE WHEN %s = 'SUBMITTED' THEN now() END, %s, 1)
            RETURNING *""", (pc["site"]["site_id"], mat["material_id"], qty, recommended, mat["unit_cost"],
                             mat.get("default_supplier_id"), need_by, status, trigger, alert_id, requested_by, status, note))
    except Exception as exc:  # noqa: BLE001
        err = classify_store_error(exc)
        if err.code == "duplicate":
            raise Conflict("a replenishment request is already open for this position", code="already_open") from exc
        raise err from exc


def _email_approver(ctx: Ctx, pc: dict, req: dict, a: rules.Assessment) -> None:
    approver = responsible(ctx.conn, pc["site"]["site_id"], pc["mat"]["category"], "APPROVER")
    rows = T.request_rows("REPLENISHMENT_SUBMITTED", req=req, site=pc["site"], material=pc["mat"], usable=a.usable,
                          reorder_point=float(pc["th"]["reorder_point"]),
                          link_url=_link(f"/replenishment?focus={req['request_id']}"))
    queue_email(ctx, "REPLENISHMENT_SUBMITTED", approver, pc["site"], pc["mat"], rows,
                T.request_subject("REPLENISHMENT_SUBMITTED", req, pc["site"], pc["mat"]),
                alert_id=req.get("alert_id"), request_id=req["request_id"])


def _email_owner_stock(ctx: Ctx, pc: dict, a: rules.Assessment, alert_id: str, req: dict | None) -> None:
    site, mat = pc["site"], pc["mat"]
    kind = T.KIND_FOR_STATUS[a.status]
    link_path = (f"/replenishment?focus={req['request_id']}" if req else f"/replenishment/new?alert_id={alert_id}")
    rows = T.stock_rows(kind, site=site, material=mat, usable=a.usable, reorder_point=float(pc["th"]["reorder_point"]),
                        safety_stock=float(pc["th"]["safety_stock"]), days_of_cover=a.days_of_cover,
                        stockout=a.projected_stockout_date, request_text=request_text(req, mat["uom"]),
                        link_url=_link(link_path), lead_time_days=int(pc["th"]["lead_time_days"]),
                        before_receipt=a.stockout_before_receipt)
    owner = responsible(ctx.conn, site["site_id"], mat["category"], "ALERT_OWNER")
    queue_email(ctx, kind, owner, site, mat, rows, T.stock_subject(kind, site, mat), alert_id=alert_id,
                request_id=req["request_id"] if req else None)
    if a.status in ("CRITICAL", "STOCKOUT"):
        esc = responsible(ctx.conn, site["site_id"], mat["category"], "ESCALATION")
        if esc is not None and (owner is None or esc["email"] != owner["email"]):
            erows = T.stock_rows("ESCALATION", site=site, material=mat, usable=a.usable,
                                 reorder_point=float(pc["th"]["reorder_point"]), safety_stock=float(pc["th"]["safety_stock"]),
                                 days_of_cover=a.days_of_cover, stockout=a.projected_stockout_date,
                                 request_text=request_text(req, mat["uom"]), link_url=_link(f"/alerts?focus={alert_id}"),
                                 severity=a.status, lead_time_days=int(pc["th"]["lead_time_days"]),
                                 before_receipt=a.stockout_before_receipt)
            queue_email(ctx, "ESCALATION", esc, site, mat, erows,
                        T.stock_subject("ESCALATION", site, mat, a.status), alert_id=alert_id,
                        request_id=req["request_id"] if req else None,
                        note="You are copied because the position is " + ("out of stock." if a.status == "STOCKOUT"
                                                                          else "below its safety stock."))


def assess_position(ctx: Ctx, site_id: str, material_id: str, cause: str | None = None) -> rules.Assessment:
    """Re-assess one position (row-locked) and apply the alert / email / replenishment policy."""
    pc = position_ctx(ctx.conn, site_id, material_id)
    a = assessment_of(pc)
    site, mat, th = pc["site"], pc["mat"], pc["th"]
    alert, req = pc["alert"], pc["req"]
    ctx.touched.add((site_id, material_id))
    label = f"{mat['description']} at {site['name']}"
    if a.breached:
        if alert is None:
            alert = one(ctx.conn, """
                INSERT INTO inventory_alert (site_id, material_id, severity, status, on_hand_at_open, reorder_point,
                    safety_stock, days_of_cover, projected_stockout_date, recommended_qty, request_id)
                VALUES (%s, %s, %s, 'OPEN', %s, %s, %s, %s, %s, %s, %s) RETURNING *""",
                        (site_id, material_id, a.status, a.usable, th["reorder_point"], th["safety_stock"],
                         a.days_of_cover, a.projected_stockout_date, a.recommended_qty,
                         req["request_id"] if req else None))
            aid = alert["alert_id"]
            add_event(ctx, "alert.opened", f"{aid} opened ({a.status})",
                      f"{label}: usable {T.qty(a.usable, mat['uom'])} vs reorder point {T.qty(th['reorder_point'])}"
                      + (f" — {cause}" if cause else ""), "danger" if a.status != "LOW" else "warning", "alert", aid,
                      site_id, material_id)
            mode = th["replenishment_mode"]
            if req is None and a.needs_reorder and mode in ("AUTO_SUBMIT", "SUGGEST"):
                status = "SUBMITTED" if mode == "AUTO_SUBMIT" else "DRAFT"
                req = _insert_request(ctx, pc, qty=a.recommended_qty, status=status,
                                      trigger="AUTO_THRESHOLD" if mode == "AUTO_SUBMIT" else "SUGGESTED",
                                      requested_by=TRACKER,
                                      need_by=rules.need_by_date(dt.date.today(), a.days_of_cover, int(th["lead_time_days"])),
                                      alert_id=aid, note=None, recommended=a.recommended_qty)
                ctx.conn.execute("UPDATE inventory_alert SET request_id = %s WHERE alert_id = %s", (req["request_id"], aid))
                verb = "submitted for approval" if status == "SUBMITTED" else "drafted for the owner"
                add_event(ctx, "request.created", f"{req['request_id']} {verb}",
                          f"{T.qty(req['qty'], mat['uom'])} of {label} ({mode.replace('_', ' ').lower()} policy)",
                          "info", "request", req["request_id"], site_id, material_id, TRACKER)
                if status == "SUBMITTED":
                    _email_approver(ctx, pc, req, a)
            elif req is not None and not alert.get("request_id"):
                ctx.conn.execute("UPDATE inventory_alert SET request_id = %s WHERE alert_id = %s", (req["request_id"], aid))
            _email_owner_stock(ctx, pc, a, aid, req)
        elif rules.worse(a.status, alert["severity"]):
            ctx.conn.execute("UPDATE inventory_alert SET severity = %s, escalated_at = now(), updated_at = now(), "
                             "status = CASE WHEN status = 'ACKNOWLEDGED' THEN 'OPEN' ELSE status END WHERE alert_id = %s",
                             (a.status, alert["alert_id"]))
            add_event(ctx, "alert.escalated", f"{alert['alert_id']} escalated to {a.status}",
                      f"{label}: usable {T.qty(a.usable, mat['uom'])}" + (f" — {cause}" if cause else ""), "danger",
                      "alert", alert["alert_id"], site_id, material_id)
            _email_owner_stock(ctx, pc, a, alert["alert_id"], req)
        if (req is not None and req["status"] == "DRAFT" and req["trigger"] == "SUGGESTED"
                and a.recommended_qty > float(req["qty"]) + 1e-9):
            # the tracker's own suggestion follows the stock until someone submits it
            ctx.conn.execute("UPDATE replenishment_request SET qty = %s, recommended_qty = %s, version = version + 1, "
                             "updated_at = now() WHERE request_id = %s", (a.recommended_qty, a.recommended_qty,
                                                                         req["request_id"]))
            add_event(ctx, "request.resized", f"{req['request_id']} re-sized to {T.qty(a.recommended_qty, mat['uom'])}",
                      f"{label}: the draft follows the order-up-to recommendation", "info", "request",
                      req["request_id"], site_id, material_id, TRACKER)
    elif alert is not None:
        resolution = "Recovered above the reorder point" + (f" ({cause})" if cause else "")
        ctx.conn.execute("UPDATE inventory_alert SET status = 'RESOLVED', resolved_at = now(), updated_at = now(), "
                         "resolution = %s WHERE alert_id = %s", (resolution[:300], alert["alert_id"]))
        add_event(ctx, "alert.resolved", f"{alert['alert_id']} resolved", f"{label}: {resolution}", "success", "alert",
                  alert["alert_id"], site_id, material_id)
    return a


# ---------------------------------------------------------------------------------------------- movements

def _apply_movement(ctx: Ctx, site_id: str, material_id: str, movement_type: str, qty: float, reference: str | None,
                    note: str | None, source: str, clamp: bool = False) -> dict:
    pc = position_ctx(ctx.conn, site_id, material_id)
    on_hand = float(pc["pos"]["on_hand"])
    uom = pc["mat"]["uom"]
    if movement_type in ("GOODS_ISSUE", "ADJUSTMENT"):
        if qty > on_hand + 1e-9:
            if not clamp:
                raise ValidationFailed(f"cannot {'issue' if movement_type == 'GOODS_ISSUE' else 'write off'} "
                                       f"{T.qty(qty, uom)}: only {T.qty(on_hand, uom)} on hand", code="insufficient_stock")
            qty = on_hand
        delta = -qty
    elif movement_type == "GOODS_RECEIPT":
        delta = qty
    elif movement_type == "CYCLE_COUNT":
        delta = qty - on_hand
    else:
        raise ValidationFailed(f"unknown movement type {movement_type}")
    new = round(on_hand + delta, 6)
    ctx.conn.execute("UPDATE inventory_position SET on_hand = %s, last_movement_at = now(), updated_at = now() "
                     "WHERE site_id = %s AND material_id = %s", (new, site_id, material_id))
    mv = one(ctx.conn, "INSERT INTO inventory_movement (site_id, material_id, movement_type, qty, on_hand_after, "
                       "reference, source, actor, note) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
             (site_id, material_id, movement_type, delta, new, reference, source, ctx.actor, note))
    add_event(ctx, "movement", f"{MOVEMENT_LABEL[movement_type]}: {T.qty(abs(delta), uom)} {pc['mat']['description']}",
              f"{pc['site']['name']} · on hand {T.qty(on_hand, uom)} → {T.qty(new, uom)}"
              + (f" · {reference}" if reference else ""), "info", "position", f"{site_id}/{material_id}", site_id,
              material_id)
    return mv


def validate_movement(movement_type: str, qty: float) -> None:
    if movement_type not in MOVEMENT_LABEL:
        raise ValidationFailed(f"movement_type must be one of {', '.join(MOVEMENT_LABEL)}")
    if qty is None or math.isnan(qty) or math.isinf(qty):
        raise ValidationFailed("qty must be a number")
    if movement_type == "CYCLE_COUNT":
        if qty < 0:
            raise ValidationFailed("a cycle count cannot be negative")
    elif qty <= 0:
        raise ValidationFailed("qty must be greater than zero")
    if qty > 1e12:
        raise ValidationFailed("qty is implausibly large")


def post_movement(actor: Actor, site_id: str, material_id: str, movement_type: str, qty: float,
                  reference: str | None = None, note: str | None = None, source: str = "APP") -> dict:
    validate_movement(movement_type, qty)
    with write_tx(actor) as ctx:
        mv = _apply_movement(ctx, site_id, material_id, movement_type, float(qty), _short(reference), _short(note), source)
        assess_position(ctx, site_id, material_id, cause=f"{MOVEMENT_LABEL[movement_type].lower()} by {ctx.actor}")
    return write_result(ctx, [mv])


def run_scenario(actor: Actor, scenario: dict, lines: list[dict]) -> dict:
    if not lines:
        raise Conflict("this scenario has nothing to consume right now (its positions are already empty)",
                       code="nothing_to_do")
    with write_tx(actor) as ctx:
        movements = []
        wo = f"WO-{scenario['site_id'][2:]}-{dt.datetime.now(dt.timezone.utc).strftime('%y%m%d%H%M')}"
        for line in sorted(lines, key=lambda x: x["material_id"]):
            mtype = scenario.get("movement_type", "GOODS_ISSUE")
            movements.append(_apply_movement(ctx, scenario["site_id"], line["material_id"], mtype,
                                             float(line["qty"]), wo if mtype == "GOODS_ISSUE" else f"QC-{wo[3:]}",
                                             scenario["title"], "MES" if mtype == "GOODS_ISSUE" else "WMS", clamp=True))
        for line in sorted(lines, key=lambda x: x["material_id"]):
            assess_position(ctx, scenario["site_id"], line["material_id"], cause=scenario["title"])
        add_event(ctx, "scenario.run", f"Scenario run: {scenario['title']}", f"{len(lines)} goods issues on {wo}",
                  "info", "scenario", scenario["scenario_id"], scenario["site_id"])
    return write_result(ctx, movements)


def write_result(ctx: Ctx, movements: list[dict]) -> dict:
    from backend.inventory import views

    snap = snapshot.load(use_cache=False)
    ix = views.Index(snap)
    rows = ix.rows()
    return {"movements": [views.movement_row(m) for m in movements],
            "positions": [rows[k] for k in sorted(ctx.touched) if k in rows], "events": ctx.events}


def _short(text: str | None, n: int = 300) -> str | None:
    t = (text or "").strip()
    return t[:n] or None


# ---------------------------------------------------------------------------------------------- thresholds

def _is_site_role(conn, actor: str, site_id: str, category: str, roles_wanted: tuple[str, ...]) -> bool:
    for r in roles_wanted:
        c = responsible(conn, site_id, category, r)
        if c is not None and c["email"] == actor:
            return True
    return False


def update_threshold(actor: Actor, site_id: str, material_id: str, body: dict) -> dict:
    vals = {k: body.get(k) for k in ("safety_stock", "reorder_point", "max_level", "min_order_qty", "order_multiple",
                                    "lead_time_days", "replenishment_mode")}
    problems = rules.validate_thresholds(vals["safety_stock"], vals["reorder_point"], vals["max_level"],
                                         vals["min_order_qty"], vals["order_multiple"], vals["lead_time_days"])
    if vals["replenishment_mode"] not in REPLENISHMENT_MODES:
        problems.append(f"replenishment_mode must be one of {', '.join(REPLENISHMENT_MODES)}")
    if problems:
        raise ValidationFailed("; ".join(problems), code="invalid_thresholds")
    reason = require_reason(body.get("reason"))
    with write_tx(actor) as ctx:
        before = one(ctx.conn, "SELECT * FROM inventory_threshold WHERE site_id = %s AND material_id = %s FOR UPDATE",
                     (site_id, material_id))
        if before is None:
            raise NotFound(f"no thresholds for {site_id} / {material_id}")
        mat = one(ctx.conn, "SELECT * FROM material WHERE material_id = %s", (material_id,))
        if not (roles.is_admin(ctx.actor) or _is_site_role(ctx.conn, ctx.actor, site_id, mat["category"],
                                                             ("ALERT_OWNER", "APPROVER"))):
            raise Forbidden("only an app admin or the site's alert owner / approver can change thresholds")
        after = one(ctx.conn, """
            UPDATE inventory_threshold SET safety_stock = %(safety_stock)s, reorder_point = %(reorder_point)s,
                max_level = %(max_level)s, min_order_qty = %(min_order_qty)s, order_multiple = %(order_multiple)s,
                lead_time_days = %(lead_time_days)s, replenishment_mode = %(replenishment_mode)s,
                version = version + 1, updated_by = %(actor)s, updated_at = now()
            WHERE site_id = %(site)s AND material_id = %(mat)s RETURNING *""",
                    {**vals, "lead_time_days": int(vals["lead_time_days"]), "actor": ctx.actor, "site": site_id,
                     "mat": material_id})
        audit(ctx, "threshold.update", "inventory_threshold", f"{site_id}/{material_id}", reason, before, after)
        add_event(ctx, "threshold.updated", f"Thresholds changed: {mat['description']}",
                  f"ROP {T.qty(before['reorder_point'])} → {T.qty(after['reorder_point'])}, SS "
                  f"{T.qty(before['safety_stock'])} → {T.qty(after['safety_stock'])} · {reason}", "info", "position",
                  f"{site_id}/{material_id}", site_id, material_id)
        assess_position(ctx, site_id, material_id, cause="threshold change")
    res = write_result(ctx, [])
    return {"position": res["positions"][0] if res["positions"] else None, "events": res["events"]}


# ---------------------------------------------------------------------------------------------- alerts

def acknowledge_alert(actor: Actor, alert_id: str, note: str | None) -> str:
    with write_tx(actor) as ctx:
        a = one(ctx.conn, "SELECT * FROM inventory_alert WHERE alert_id = %s FOR UPDATE", (alert_id,))
        if a is None:
            raise NotFound(f"alert {alert_id} not found")
        if a["status"] == "RESOLVED":
            raise Conflict(f"{alert_id} is already resolved", code="resolved")
        if a["status"] == "OPEN":
            ctx.conn.execute("UPDATE inventory_alert SET status = 'ACKNOWLEDGED', acknowledged_by = %s, "
                             "acknowledged_at = now(), ack_note = %s, updated_at = now() WHERE alert_id = %s",
                             (ctx.actor, _short(note), alert_id))
            add_event(ctx, "alert.acknowledged", f"{alert_id} acknowledged", _short(note), "info", "alert", alert_id,
                      a["site_id"], a["material_id"])
    return alert_id


# ---------------------------------------------------------------------------------------------- replenishment

def _load_request(ctx: Ctx, request_id: str, version: int | None) -> tuple[dict, dict]:
    req = one(ctx.conn, "SELECT * FROM replenishment_request WHERE request_id = %s FOR UPDATE", (request_id,))
    if req is None:
        raise NotFound(f"request {request_id} not found")
    if version is not None and int(version) != int(req["version"]):
        raise Conflict(f"{request_id} was changed by someone else (version {req['version']}, you sent {version})",
                       code="stale_version")
    pc = position_ctx(ctx.conn, req["site_id"], req["material_id"])
    return req, pc


def _bump(ctx: Ctx, request_id: str, sets: str, params: tuple) -> dict:
    return one(ctx.conn, f"UPDATE replenishment_request SET {sets}, version = version + 1, updated_at = now() "
                         "WHERE request_id = %s RETURNING *", (*params, request_id))


def create_request(actor: Actor, body: dict) -> dict:
    qty = body.get("qty")
    if qty is None or not isinstance(qty, (int, float)) or qty <= 0 or qty > 1e12:
        raise ValidationFailed("qty must be greater than zero")
    need_by = body.get("need_by_date")
    if need_by is not None and not isinstance(need_by, dt.date):
        try:
            need_by = dt.date.fromisoformat(str(need_by)[:10])
        except ValueError as exc:
            raise ValidationFailed("need_by_date must be YYYY-MM-DD") from exc
    with write_tx(actor) as ctx:
        pc = position_ctx(ctx.conn, body["site_id"], body["material_id"])
        if pc["req"] is not None:
            raise Conflict(f"{pc['req']['request_id']} is already open for this position ({pc['req']['status']})",
                           code="already_open", extra={"request_id": pc["req"]["request_id"]})
        a = assessment_of(pc)
        alert_id = body.get("alert_id") or (pc["alert"]["alert_id"] if pc["alert"] else None)
        if alert_id and not one(ctx.conn, "SELECT 1 AS x FROM inventory_alert WHERE alert_id = %s", (alert_id,)):
            raise NotFound(f"alert {alert_id} not found")
        status = "SUBMITTED" if body.get("submit") else "DRAFT"
        req = _insert_request(ctx, pc, qty=float(qty), status=status, trigger="MANUAL", requested_by=ctx.actor,
                              need_by=need_by or rules.need_by_date(dt.date.today(), a.days_of_cover,
                                                                    int(pc["th"]["lead_time_days"])),
                              alert_id=alert_id, note=_short(body.get("note")), recommended=a.recommended_qty)
        if alert_id:
            ctx.conn.execute("UPDATE inventory_alert SET request_id = %s WHERE alert_id = %s AND status <> 'RESOLVED'",
                             (req["request_id"], alert_id))
        add_event(ctx, "request.created", f"{req['request_id']} {'submitted' if status == 'SUBMITTED' else 'drafted'}",
                  f"{T.qty(req['qty'], pc['mat']['uom'])} of {pc['mat']['description']} for {pc['site']['name']}",
                  "info", "request", req["request_id"], req["site_id"], req["material_id"])
        if status == "SUBMITTED":
            _email_approver(ctx, pc, req, a)
        rid = req["request_id"]
    return {"request_id": rid, "events": ctx.events}


def submit_request(actor: Actor, request_id: str, version: int | None) -> dict:
    with write_tx(actor) as ctx:
        req, pc = _load_request(ctx, request_id, version)
        if req["status"] != "DRAFT":
            raise Conflict(f"{request_id} is {req['status']}, only a DRAFT can be submitted", code="bad_state")
        req = _bump(ctx, request_id, "status = 'SUBMITTED', submitted_at = now()", ())
        add_event(ctx, "request.submitted", f"{request_id} submitted for approval",
                  f"{T.qty(req['qty'], pc['mat']['uom'])} of {pc['mat']['description']}", "info", "request", request_id,
                  req["site_id"], req["material_id"])
        _email_approver(ctx, pc, req, assessment_of(pc))
    return {"request_id": request_id, "events": ctx.events}


def _require_approver(ctx: Ctx, pc: dict) -> None:
    if roles.is_admin(ctx.actor):
        return
    if _is_site_role(ctx.conn, ctx.actor, pc["site"]["site_id"], pc["mat"]["category"], ("APPROVER",)):
        return
    raise Forbidden("only the site's approver or an app admin can decide on this request")


def _email_owner_request(ctx: Ctx, kind: str, pc: dict, req: dict) -> None:
    a = assessment_of(pc)
    owner = responsible(ctx.conn, pc["site"]["site_id"], pc["mat"]["category"], "ALERT_OWNER")
    rows = T.request_rows(kind, req=req, site=pc["site"], material=pc["mat"], usable=a.usable,
                          reorder_point=float(pc["th"]["reorder_point"]),
                          link_url=_link(f"/replenishment?focus={req['request_id']}"))
    queue_email(ctx, kind, owner, pc["site"], pc["mat"], rows, T.request_subject(kind, req, pc["site"], pc["mat"]),
                alert_id=req.get("alert_id"), request_id=req["request_id"])


def approve_request(actor: Actor, request_id: str, version: int | None, note: str | None) -> dict:
    with write_tx(actor) as ctx:
        req, pc = _load_request(ctx, request_id, version)
        _require_approver(ctx, pc)
        if req["status"] != "SUBMITTED":
            raise Conflict(f"{request_id} is {req['status']}, only a SUBMITTED request can be approved", code="bad_state")
        lead = int(pc["th"]["lead_time_days"])
        po = str(one(ctx.conn, "SELECT nextval('po_no_seq') AS n")["n"])
        req = _bump(ctx, request_id, "status = 'ORDERED', decided_by = %s, decided_at = now(), decision_note = %s, "
                                     "po_number = %s, ordered_at = now(), expected_receipt_date = current_date + %s",
                    (ctx.actor, _short(note), po, lead))
        add_event(ctx, "request.ordered", f"{request_id} approved — PO {po} issued",
                  f"{T.qty(req['qty'], pc['mat']['uom'])} of {pc['mat']['description']}, ETA "
                  f"{req['expected_receipt_date'].isoformat()} (simulated ERP)", "success", "request", request_id,
                  req["site_id"], req["material_id"])
        pc["req"] = req
        _email_owner_request(ctx, "REPLENISHMENT_ORDERED", pc, req)
        assess_position(ctx, req["site_id"], req["material_id"], cause=f"PO {po}")
    return {"request_id": request_id, "events": ctx.events}


def reject_request(actor: Actor, request_id: str, version: int | None, note: str | None) -> dict:
    text = require_reason(note)
    with write_tx(actor) as ctx:
        req, pc = _load_request(ctx, request_id, version)
        _require_approver(ctx, pc)
        if req["status"] != "SUBMITTED":
            raise Conflict(f"{request_id} is {req['status']}, only a SUBMITTED request can be rejected", code="bad_state")
        req = _bump(ctx, request_id, "status = 'REJECTED', decided_by = %s, decided_at = now(), decision_note = %s",
                    (ctx.actor, text))
        audit(ctx, "request.reject", "replenishment_request", request_id, text, None, {"status": "REJECTED"})
        add_event(ctx, "request.rejected", f"{request_id} rejected", text, "warning", "request", request_id,
                  req["site_id"], req["material_id"])
        _email_owner_request(ctx, "REPLENISHMENT_REJECTED", pc, req)
    return {"request_id": request_id, "events": ctx.events}


def cancel_request(actor: Actor, request_id: str, version: int | None, note: str | None) -> dict:
    text = require_reason(note)
    with write_tx(actor) as ctx:
        req, _pc = _load_request(ctx, request_id, version)
        if req["status"] not in ("DRAFT", "SUBMITTED"):
            raise Conflict(f"{request_id} is {req['status']}: only DRAFT or SUBMITTED requests can be cancelled"
                           + (" (the PO is already issued)" if req["status"] == "ORDERED" else ""), code="bad_state")
        if not (roles.is_admin(ctx.actor) or req["requested_by"] in (ctx.actor, TRACKER)):
            raise Forbidden("only the requester or an app admin can cancel this request")
        _bump(ctx, request_id, "status = 'CANCELLED', decision_note = %s, decided_by = %s, decided_at = now()",
              (text, ctx.actor))
        add_event(ctx, "request.cancelled", f"{request_id} cancelled", text, "info", "request", request_id,
                  req["site_id"], req["material_id"])
    return {"request_id": request_id, "events": ctx.events}


def receive_request(actor: Actor, request_id: str, received_qty: float | None) -> dict:
    if received_qty is not None and (not isinstance(received_qty, (int, float)) or received_qty <= 0):
        raise ValidationFailed("received_qty must be greater than zero")
    with write_tx(actor) as ctx:
        req, pc = _load_request(ctx, request_id, None)
        if req["status"] != "ORDERED":
            raise Conflict(f"{request_id} is {req['status']}, only an ORDERED request can be received", code="bad_state")
        got = float(received_qty or req["qty"])
        mv = _apply_movement(ctx, req["site_id"], req["material_id"], "GOODS_RECEIPT", got, f"PO {req['po_number']}",
                             f"Goods receipt for {request_id}", "ERP")
        req = _bump(ctx, request_id, "status = 'RECEIVED', received_at = now(), received_qty = %s", (got,))
        add_event(ctx, "request.received", f"{request_id} received",
                  f"{T.qty(got, pc['mat']['uom'])} on PO {req['po_number']}", "success", "request", request_id,
                  req["site_id"], req["material_id"])
        assess_position(ctx, req["site_id"], req["material_id"], cause=f"goods receipt for {request_id}")
        pc = position_ctx(ctx.conn, req["site_id"], req["material_id"])
        _email_owner_request(ctx, "REPLENISHMENT_RECEIVED", pc, req)
    res = write_result(ctx, [mv])
    res["request_id"] = request_id
    return res


# ---------------------------------------------------------------------------------------------- sweep

def sweep(actor_email: str = TRACKER) -> dict:
    """Re-assess every position (background thread every OIT_SWEEP_INTERVAL_S, or an admin's Run now)."""
    migrations.ensure()
    events: list[dict] = []
    with lakebase.connection() as conn:
        keys = [(r["site_id"], r["material_id"]) for r in
                q(conn, "SELECT site_id, material_id FROM inventory_position ORDER BY site_id, material_id")]
    for site_id, material_id in keys:
        try:
            with lakebase.connection() as conn:
                with conn.transaction():
                    ctx = Ctx(conn=conn, actor=actor_email)
                    assess_position(ctx, site_id, material_id, cause="scheduled assessment")
                    events.extend(ctx.events)
        except Exception as exc:  # noqa: BLE001 — one bad position must not stop the sweep
            log.warning("assessment of %s/%s failed: %s", site_id, material_id, exc)
    if events:
        snapshot.invalidate()
    return {"assessed": len(keys), "events": events}


def open_request_statuses() -> tuple[str, ...]:
    return OPEN_REQUEST_STATUSES
