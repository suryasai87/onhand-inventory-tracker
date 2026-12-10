"""Read views — pure functions from a ``Snapshot`` to the payloads of ``frontend/src/lib/types.ts``.

No I/O here: every tier (Lakebase, warehouse over UC, synthetic) feeds the same functions, and the offline tests
exercise them on the synthetic tier.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from typing import Any, Iterable

from backend.core.jsonutil import clean
from backend.inventory import rules
from backend.inventory.schema import OPEN_REQUEST_STATUSES
from backend.inventory.snapshot import Snapshot

ADU_WINDOW_DAYS = 28
STATUS_ORDER = {"STOCKOUT": 0, "CRITICAL": 1, "LOW": 2, "OK": 3, "OVERSTOCK": 4}
CATEGORY_ORDER = ["API", "Excipient", "Primary packaging", "Secondary packaging", "Process consumable", "MRO spare"]


def iso(value: Any) -> Any:
    return clean(value)


class Index:
    """Lookups over one snapshot (built once per request)."""

    def __init__(self, snap: Snapshot, today: dt.date | None = None) -> None:
        self.snap = snap
        self.now = snap.as_of
        self.today = today or snap.as_of.date()
        self.sites = {r["site_id"]: r for r in snap.rows("site")}
        self.materials = {r["material_id"]: r for r in snap.rows("material")}
        self.suppliers = {r["supplier_id"]: r for r in snap.rows("supplier")}
        self.contacts = {r["contact_id"]: r for r in snap.rows("contact")}
        self.thresholds = {(r["site_id"], r["material_id"]): r for r in snap.rows("inventory_threshold")}
        self.positions = {(r["site_id"], r["material_id"]): r for r in snap.rows("inventory_position")}
        self.settings = {r["key"]: r["value"] for r in snap.rows("app_setting")}
        self.routing: dict[tuple[str, str, str], str] = {
            (r["site_id"], r["category"], r["responsibility"]): r["contact_id"] for r in snap.rows("site_responsibility")}
        self.alerts = sorted(snap.rows("inventory_alert"), key=lambda a: a["opened_at"], reverse=True)
        self.alerts_by_id = {a["alert_id"]: a for a in self.alerts}
        self.open_alert = {(a["site_id"], a["material_id"]): a for a in self.alerts if a["status"] != "RESOLVED"}
        self.requests = sorted(snap.rows("replenishment_request"), key=lambda r: r["created_at"], reverse=True)
        self.requests_by_id = {r["request_id"]: r for r in self.requests}
        self.open_request = {(r["site_id"], r["material_id"]): r for r in self.requests
                             if r["status"] in OPEN_REQUEST_STATUSES}
        self.notifications = sorted(snap.rows("notification"), key=lambda n: n["created_at"], reverse=True)
        self.notes_by_alert: dict[str, list[dict]] = defaultdict(list)
        for n in self.notifications:
            if n.get("alert_id"):
                self.notes_by_alert[n["alert_id"]].append(n)
        self.movements: dict[tuple[str, str], list[dict]] = defaultdict(list)
        for m in snap.rows("inventory_movement"):
            self.movements[(m["site_id"], m["material_id"])].append(m)
        cutoff = self.now - dt.timedelta(days=ADU_WINDOW_DAYS)
        self.adu: dict[tuple[str, str], float] = {}
        for key, rows in self.movements.items():
            issued = sum(-m["qty"] for m in rows if m["movement_type"] == "GOODS_ISSUE" and m["created_at"] >= cutoff)
            self.adu[key] = issued / ADU_WINDOW_DAYS
        self._rows: dict[tuple[str, str], dict] | None = None

    # ------------------------------------------------------------------ routing
    def person(self, contact_id: str | None) -> dict | None:
        c = self.contacts.get(contact_id or "")
        if c is None:
            return None
        return {"contact_id": c["contact_id"], "full_name": c["full_name"], "email": c["email"], "title": c["title"]}

    def responsible(self, site_id: str, category: str | None, responsibility: str) -> dict | None:
        """Category-specific assignment first, then the site default; inactive contacts are skipped."""
        for cat in ([category] if category else []) + ["*"]:
            cid = self.routing.get((site_id, cat, responsibility))
            c = self.contacts.get(cid or "")
            if c is not None and c.get("active", True):
                return self.person(cid)
        return None

    # ------------------------------------------------------------------ positions
    def assessment(self, key: tuple[str, str]) -> rules.Assessment:
        p, t = self.positions[key], self.thresholds[key]
        req = self.open_request.get(key)
        on_order = req["qty"] if req and req["status"] == "ORDERED" else 0.0
        eta = req.get("expected_receipt_date") if req and req["status"] == "ORDERED" else None
        return rules.assess(on_hand=p["on_hand"], allocated=p["allocated"], on_order=on_order,
                            safety_stock=t["safety_stock"], reorder_point=t["reorder_point"], max_level=t["max_level"],
                            min_order_qty=t["min_order_qty"], order_multiple=t["order_multiple"],
                            lead_time_days=t["lead_time_days"], adu=self.adu.get(key, 0.0), today=self.today,
                            expected_receipt=eta)

    def position_row(self, key: tuple[str, str]) -> dict:
        p, t = self.positions[key], self.thresholds[key]
        site, m = self.sites[key[0]], self.materials[key[1]]
        a = self.assessment(key)
        alert = self.open_alert.get(key)
        req = self.open_request.get(key)
        on_order = req["qty"] if req and req["status"] == "ORDERED" else 0.0
        return {
            "site_id": site["site_id"], "site_code": site["site_code"], "site_name": site["name"],
            "material_id": m["material_id"], "sku": m["sku"], "description": m["description"],
            "category": m["category"], "uom": m["uom"], "criticality": m["criticality"],
            "gmp_critical": bool(m["gmp_critical"]), "storage_location": p["storage_location"],
            "on_hand": p["on_hand"], "allocated": p["allocated"], "quarantine": p["quarantine"],
            "usable": a.usable, "on_order": on_order,
            "safety_stock": t["safety_stock"], "reorder_point": t["reorder_point"], "max_level": t["max_level"],
            "min_order_qty": t["min_order_qty"], "order_multiple": t["order_multiple"],
            "lead_time_days": t["lead_time_days"], "replenishment_mode": t["replenishment_mode"],
            "adu": round(self.adu.get(key, 0.0), 3), "days_of_cover": a.days_of_cover,
            "projected_stockout_date": iso(a.projected_stockout_date),
            "stockout_before_receipt": a.stockout_before_receipt if a.breached else False,
            "status": a.status, "pct_of_reorder_point": a.pct_of_reorder_point, "recommended_qty": a.recommended_qty,
            "unit_cost": m["unit_cost"], "value_on_hand": round(p["on_hand"] * m["unit_cost"], 2),
            "open_alert": ({"alert_id": alert["alert_id"], "alert_no": alert["alert_id"], "severity": alert["severity"],
                            "status": alert["status"]} if alert else None),
            "open_request": self.request_ref(req),
            "owner": self.responsible(site["site_id"], m["category"], "ALERT_OWNER"),
            "last_movement_at": iso(p.get("last_movement_at")),
            "threshold_updated_by": t.get("updated_by"), "threshold_updated_at": iso(t.get("updated_at")),
        }

    def rows(self) -> dict[tuple[str, str], dict]:
        if self._rows is None:
            self._rows = {k: self.position_row(k) for k in self.positions if k in self.thresholds
                          and k[0] in self.sites and k[1] in self.materials}
        return self._rows

    @staticmethod
    def request_ref(req: dict | None) -> dict | None:
        if not req:
            return None
        return {"request_id": req["request_id"], "request_no": req["request_id"], "status": req["status"],
                "qty": req["qty"]}

    # ------------------------------------------------------------------ alerts / requests / notifications
    def alert_row(self, a: dict) -> dict:
        key = (a["site_id"], a["material_id"])
        site, m = self.sites.get(a["site_id"], {}), self.materials.get(a["material_id"], {})
        row = self.rows().get(key)
        req = self.requests_by_id.get(a.get("request_id") or "")
        if req is None and a["status"] != "RESOLVED":
            req = self.open_request.get(key)
        notes = self.notes_by_alert.get(a["alert_id"], [])
        return {
            "alert_id": a["alert_id"], "alert_no": a["alert_id"], "site_id": a["site_id"],
            "site_code": site.get("site_code", ""), "site_name": site.get("name", a["site_id"]),
            "material_id": a["material_id"], "sku": m.get("sku", ""), "description": m.get("description", a["material_id"]),
            "category": m.get("category", ""), "uom": m.get("uom", ""), "severity": a["severity"], "status": a["status"],
            "opened_at": iso(a["opened_at"]), "updated_at": iso(a["updated_at"]),
            "on_hand_at_open": a["on_hand_at_open"], "usable_now": row["usable"] if row else None,
            "reorder_point": a["reorder_point"], "safety_stock": a["safety_stock"],
            "days_of_cover": row["days_of_cover"] if (row and a["status"] != "RESOLVED") else a.get("days_of_cover"),
            "projected_stockout_date": (row["projected_stockout_date"] if (row and a["status"] != "RESOLVED")
                                        else iso(a.get("projected_stockout_date"))),
            "recommended_qty": row["recommended_qty"] if (row and a["status"] != "RESOLVED") else a.get("recommended_qty", 0),
            "owner": self.responsible(a["site_id"], m.get("category"), "ALERT_OWNER"),
            "acknowledged_by": a.get("acknowledged_by"), "acknowledged_at": iso(a.get("acknowledged_at")),
            "ack_note": a.get("ack_note"), "resolved_at": iso(a.get("resolved_at")), "resolution": a.get("resolution"),
            "request": self.request_ref(req),
            "notifications": [{"notification_id": n["notification_id"], "kind": n["kind"], "status": n["status"],
                               "intended_recipient": n["intended_recipient"], "delivered_to": n.get("delivered_to"),
                               "sent_at": iso(n.get("sent_at"))} for n in notes],
        }

    def can_approve(self, actor_email: str, is_admin: bool, site_id: str, category: str | None) -> bool:
        if is_admin:
            return True
        approver = self.responsible(site_id, category, "APPROVER")
        return bool(approver and approver["email"] == (actor_email or "").lower())

    def request_row(self, r: dict, actor_email: str = "", is_admin: bool = False) -> dict:
        site, m = self.sites.get(r["site_id"], {}), self.materials.get(r["material_id"], {})
        sup = self.suppliers.get(r.get("supplier_id") or "")
        return {
            "request_id": r["request_id"], "request_no": r["request_id"], "site_id": r["site_id"],
            "site_code": site.get("site_code", ""), "site_name": site.get("name", r["site_id"]),
            "material_id": r["material_id"], "sku": m.get("sku", ""), "description": m.get("description", r["material_id"]),
            "category": m.get("category", ""), "uom": m.get("uom", ""), "qty": r["qty"],
            "recommended_qty": r.get("recommended_qty") or 0.0, "unit_cost": r.get("unit_cost") or 0.0,
            "est_value": round(r["qty"] * (r.get("unit_cost") or 0.0), 2),
            "supplier": {"supplier_id": sup["supplier_id"], "name": sup["name"]} if sup else None,
            "need_by_date": iso(r.get("need_by_date")), "status": r["status"], "trigger": r["trigger"],
            "alert_id": r.get("alert_id"), "alert_no": r.get("alert_id"), "requested_by": r["requested_by"],
            "created_at": iso(r["created_at"]), "submitted_at": iso(r.get("submitted_at")),
            "decided_by": r.get("decided_by"), "decided_at": iso(r.get("decided_at")),
            "decision_note": r.get("decision_note"), "po_number": r.get("po_number"), "ordered_at": iso(r.get("ordered_at")),
            "expected_receipt_date": iso(r.get("expected_receipt_date")), "received_at": iso(r.get("received_at")),
            "received_qty": r.get("received_qty"), "note": r.get("note"),
            "approver": self.responsible(r["site_id"], m.get("category"), "APPROVER"),
            "can_approve": r["status"] == "SUBMITTED" and self.can_approve(actor_email, is_admin, r["site_id"], m.get("category")),
            "version": r.get("version", 1),
        }

    def notification_row(self, n: dict) -> dict:
        site, m = self.sites.get(n.get("site_id") or "", {}), self.materials.get(n.get("material_id") or "", {})
        return {
            "notification_id": n["notification_id"], "kind": n["kind"], "status": n["status"], "channel": n["channel"],
            "subject": n["subject"], "intended_recipient": n["intended_recipient"], "intended_name": n.get("intended_name"),
            "delivered_to": n.get("delivered_to"), "reason": n.get("reason"), "site_id": n.get("site_id"),
            "site_name": site.get("name"), "material_id": n.get("material_id"), "sku": m.get("sku"),
            "description": m.get("description"), "alert_id": n.get("alert_id"), "alert_no": n.get("alert_id"),
            "request_id": n.get("request_id"), "request_no": n.get("request_id"), "batch_id": n.get("batch_id"),
            "job_run_id": n.get("job_run_id"), "run_url": n.get("run_url"), "error": n.get("error"),
            "created_at": iso(n["created_at"]), "sent_at": iso(n.get("sent_at")), "attempts": n.get("attempts", 0),
        }


def _sort_breached(rows: Iterable[dict]) -> list[dict]:
    return sorted(rows, key=lambda r: (STATUS_ORDER[r["status"]], r["days_of_cover"] if r["days_of_cover"] is not None else 1e9,
                                       r["site_code"], r["sku"]))


def categories(ix: Index) -> list[str]:
    present = {m["category"] for m in ix.materials.values()}
    return [c for c in CATEGORY_ORDER if c in present] + sorted(present - set(CATEGORY_ORDER))


def sites_list(ix: Index) -> list[dict]:
    return [dict(s) for s in sorted(ix.sites.values(), key=lambda s: s["site_code"])]


# ---------------------------------------------------------------------------------------------- payloads

def positions_view(snap: Snapshot, site_id: str | None = None, category: str | None = None,
                   status: str | None = None, q: str | None = None) -> dict:
    ix = Index(snap)
    rows = list(ix.rows().values())
    if site_id:
        rows = [r for r in rows if r["site_id"] == site_id]
    if category:
        rows = [r for r in rows if r["category"] == category]
    if status:
        st = status.upper()
        rows = [r for r in rows if (r["status"] in rules.BREACHES if st == "BREACHED" else r["status"] == st)]
    if q:
        needle = q.strip().lower()
        rows = [r for r in rows if needle in f"{r['sku']} {r['description']} {r['site_name']} {r['site_code']} "
                                             f"{r['category']} {r['storage_location']}".lower()]
    rows = sorted(rows, key=lambda r: (r["site_code"], STATUS_ORDER[r["status"]], r["category"], r["description"]))
    return {**snap.envelope(), "rows": rows, "categories": categories(ix), "sites": sites_list(ix)}


def history(movements: list[dict], current_on_hand: float, today: dt.date, days: int = 60) -> list[dict]:
    """End-of-day on hand for the last ``days`` days (oldest first) plus that day's issued / received totals."""
    by_day: dict[dt.date, list[dict]] = defaultdict(list)
    for m in sorted(movements, key=lambda m: (m["created_at"], m.get("movement_id") or 0)):
        by_day[m["created_at"].date()].append(m)
    start = today - dt.timedelta(days=days - 1)
    first = min(by_day) if by_day else None
    if first is not None and first <= start:
        prior = [m for d, ms in by_day.items() if d < start for m in ms]
        level = prior[-1]["on_hand_after"] if prior else by_day[first][0]["on_hand_after"] - by_day[first][0]["qty"]
    elif first is not None:
        level = by_day[first][0]["on_hand_after"] - by_day[first][0]["qty"]
    else:
        level = current_on_hand
    out = []
    for i in range(days):
        d = start + dt.timedelta(days=i)
        ms = by_day.get(d, [])
        issued = sum(-m["qty"] for m in ms if m["qty"] < 0 and m["movement_type"] in ("GOODS_ISSUE", "ADJUSTMENT"))
        received = sum(m["qty"] for m in ms if m["movement_type"] == "GOODS_RECEIPT")
        if ms:
            level = ms[-1]["on_hand_after"]
        out.append({"date": d.isoformat(), "on_hand": round(level, 3), "issued": round(issued, 3),
                    "received": round(received, 3)})
    if out:
        out[-1]["on_hand"] = round(current_on_hand, 3)
    return out


def movement_row(m: dict) -> dict:
    return {"movement_id": str(m.get("movement_id") or ""), "site_id": m["site_id"], "material_id": m["material_id"],
            "movement_type": m["movement_type"], "qty": m["qty"], "on_hand_after": m["on_hand_after"],
            "reference": m.get("reference"), "source": m["source"], "actor": m["actor"], "note": m.get("note"),
            "created_at": iso(m["created_at"])}


def position_detail(snap: Snapshot, site_id: str, material_id: str, actor_email: str = "",
                    is_admin: bool = False) -> dict | None:
    ix = Index(snap)
    key = (site_id, material_id)
    row = ix.rows().get(key)
    if row is None:
        return None
    m = ix.materials[material_id]
    mv = ix.movements.get(key, [])
    sup = ix.suppliers.get(m.get("default_supplier_id") or "")
    return {
        **snap.envelope(), "position": row, "site": dict(ix.sites[site_id]), "material": dict(m),
        "supplier": dict(sup) if sup else None,
        "history": history(mv, ix.positions[key]["on_hand"], ix.today),
        "movements": [movement_row(x) for x in sorted(mv, key=lambda x: (x["created_at"], x.get("movement_id") or 0),
                                                       reverse=True)[:40]],
        "alerts": [ix.alert_row(a) for a in ix.alerts if (a["site_id"], a["material_id"]) == key][:20],
        "requests": [ix.request_row(r, actor_email, is_admin) for r in ix.requests
                     if (r["site_id"], r["material_id"]) == key][:20],
        "routing": {"alert_owner": ix.responsible(site_id, m["category"], "ALERT_OWNER"),
                    "approver": ix.responsible(site_id, m["category"], "APPROVER"),
                    "escalation": ix.responsible(site_id, m["category"], "ESCALATION")},
    }


def alerts_view(snap: Snapshot, status: str | None = "open", site_id: str | None = None) -> dict:
    ix = Index(snap)
    rows = ix.alerts
    if site_id:
        rows = [a for a in rows if a["site_id"] == site_id]
    counts = {s: sum(1 for a in rows if a["status"] == s) for s in ("OPEN", "ACKNOWLEDGED", "RESOLVED")}
    # "open" (default) = OPEN + ACKNOWLEDGED; "all"; or one exact status ("OPEN", "ACKNOWLEDGED", "RESOLVED")
    if status in (None, "", "open"):
        rows = [a for a in rows if a["status"] != "RESOLVED"]
    elif status != "all":
        rows = [a for a in rows if a["status"] == status.upper()]
    sev = {"STOCKOUT": 0, "CRITICAL": 1, "LOW": 2}
    rows = sorted(rows, key=lambda a: (a["status"] == "RESOLVED", sev.get(a["severity"], 3),
                                       -a["opened_at"].timestamp()))
    return {**snap.envelope(), "rows": [ix.alert_row(a) for a in rows], "counts": counts}


def requests_view(snap: Snapshot, status: str | None = "open", site_id: str | None = None, actor_email: str = "",
                  is_admin: bool = False) -> dict:
    ix = Index(snap)
    rows = ix.requests
    if site_id:
        rows = [r for r in rows if r["site_id"] == site_id]
    counts = {s: sum(1 for r in rows if r["status"] == s)
              for s in ("DRAFT", "SUBMITTED", "ORDERED", "RECEIVED", "REJECTED", "CANCELLED")}
    if status is None or status == "open":
        rows = [r for r in rows if r["status"] in OPEN_REQUEST_STATUSES]
    elif status != "all":
        rows = [r for r in rows if r["status"] == status.upper()]
    return {**snap.envelope(), "rows": [ix.request_row(r, actor_email, is_admin) for r in rows], "counts": counts}


def request_draft(snap: Snapshot, site_id: str | None, material_id: str | None, alert_id: str | None) -> dict | None:
    ix = Index(snap)
    alert = ix.alerts_by_id.get(alert_id or "") if alert_id else None
    if alert is not None:
        site_id, material_id = alert["site_id"], alert["material_id"]
    key = (site_id or "", material_id or "")
    row = ix.rows().get(key)
    if row is None:
        return None
    t = ix.thresholds[key]
    m = ix.materials[key[1]]
    sup = ix.suppliers.get(m.get("default_supplier_id") or "")
    suggested = row["recommended_qty"] or rules.round_up(max(row["max_level"] - row["usable"] - row["on_order"],
                                                             row["min_order_qty"]), row["order_multiple"])
    open_alert = ix.open_alert.get(key)
    use_alert = alert if (alert and alert["status"] != "RESOLVED") else open_alert
    return {
        **snap.envelope(), "position": row, "suggested_qty": suggested,
        "need_by_date": rules.need_by_date(ix.today, row["days_of_cover"], t["lead_time_days"]).isoformat(),
        "supplier": dict(sup) if sup else None, "existing_open_request": ix.request_ref(ix.open_request.get(key)),
        "alert": ({"alert_id": use_alert["alert_id"], "alert_no": use_alert["alert_id"], "severity": use_alert["severity"],
                   "status": use_alert["status"]} if use_alert else None),
    }


def notifications_view(snap: Snapshot, status: str | None = None, kind: str | None = None, limit: int = 200) -> dict:
    ix = Index(snap)
    rows = ix.notifications
    counts = {s: sum(1 for n in rows if n["status"] == s) for s in ("PENDING", "DISPATCHING", "SENT", "SIMULATED", "FAILED")}
    if status:
        rows = [n for n in rows if n["status"] == status.upper()]
    if kind:
        rows = [n for n in rows if n["kind"] == kind.upper()]
    return {**snap.envelope(), "rows": [ix.notification_row(n) for n in rows[:max(1, min(limit, 500))]], "counts": counts}


def activity_row(e: dict) -> dict:
    return {"at": iso(e["occurred_at"]), "kind": e["kind"], "title": e["title"], "detail": e.get("detail"),
            "actor": e.get("actor"), "severity": e.get("severity") or "info", "entity": e.get("entity"),
            "entity_id": e.get("entity_id"), "site_id": e.get("site_id"), "material_id": e.get("material_id")}


def dispatch_counts(ix: Index) -> dict:
    day_ago = ix.now - dt.timedelta(hours=24)
    recent = [n for n in ix.notifications if n["created_at"] >= day_ago and n["channel"] != "SEED"]
    return {"pending": sum(1 for n in ix.notifications if n["status"] in ("PENDING", "DISPATCHING")),
            "sent_24h": sum(1 for n in recent if n["status"] == "SENT"),
            "simulated_24h": sum(1 for n in recent if n["status"] == "SIMULATED"),
            "failed_24h": sum(1 for n in recent if n["status"] == "FAILED")}


def overview_view(snap: Snapshot, dispatch: dict) -> dict:
    ix = Index(snap)
    rows = list(ix.rows().values())
    breached = [r for r in rows if r["status"] in rules.BREACHES]
    sites = []
    for s in sites_list(ix):
        srows = [r for r in rows if r["site_id"] == s["site_id"]]
        counts = {k: sum(1 for r in srows if r["status"] == k) for k in ("STOCKOUT", "CRITICAL", "LOW", "OK", "OVERSTOCK")}
        healthy = counts["OK"] + counts["OVERSTOCK"]
        sites.append({**s, "positions": len(srows), "counts": counts,
                      "open_alerts": sum(1 for a in ix.open_alert.values() if a["site_id"] == s["site_id"]),
                      "open_requests": sum(1 for r in ix.open_request.values() if r["site_id"] == s["site_id"]),
                      "health_pct": round(100.0 * healthy / len(srows), 1) if srows else 100.0,
                      "value_on_hand": round(sum(r["value_on_hand"] for r in srows), 2),
                      "owner": ix.responsible(s["site_id"], None, "ALERT_OWNER")})
    by_cat = [{"category": c, "positions": sum(1 for r in rows if r["category"] == c),
               "below_threshold": sum(1 for r in breached if r["category"] == c)} for c in categories(ix)]
    counts = dispatch_counts(ix)
    kpis = {
        "sites": len(ix.sites), "positions": len(rows), "below_threshold": len(breached),
        "critical": sum(1 for r in breached if r["status"] in ("CRITICAL", "STOCKOUT")),
        "stockouts": sum(1 for r in breached if r["status"] == "STOCKOUT"),
        "open_alerts": len(ix.open_alert), "open_requests": len(ix.open_request),
        "awaiting_approval": sum(1 for r in ix.open_request.values() if r["status"] == "SUBMITTED"),
        "value_on_hand": round(sum(r["value_on_hand"] for r in rows), 2),
        "value_at_risk": round(sum(r["recommended_qty"] * r["unit_cost"] for r in breached), 2),
        "emails_sent_24h": counts["sent_24h"], "emails_simulated_24h": counts["simulated_24h"],
        "emails_pending": counts["pending"],
    }
    activity = sorted(snap.rows("activity_event"), key=lambda e: e["occurred_at"], reverse=True)[:25]
    return {**snap.envelope(), "kpis": kpis, "sites": sites, "hot_list": _sort_breached(breached)[:12],
            "by_category": by_cat, "activity": [activity_row(e) for e in activity],
            "dispatch": {**dispatch, **counts}}


def routing_view(snap: Snapshot, workspace_users: dict[str, bool] | None = None) -> dict:
    ix = Index(snap)
    wu = workspace_users or {}
    contacts = [{"contact_id": c["contact_id"], "full_name": c["full_name"], "email": c["email"], "title": c["title"],
                 "phone": c.get("phone"), "active": bool(c.get("active", True)),
                 "is_workspace_user": wu.get(c["email"])} for c in sorted(ix.contacts.values(), key=lambda c: c["contact_id"])]
    assignments = [{"site_id": r["site_id"], "category": None if r["category"] == "*" else r["category"],
                    "responsibility": r["responsibility"], "contact_id": r["contact_id"],
                    "updated_by": r.get("updated_by"), "updated_at": iso(r.get("updated_at"))}
                   for r in sorted(snap.rows("site_responsibility"),
                                   key=lambda r: (r["site_id"], r["category"] != "*", r["category"], r["responsibility"]))]
    return {**snap.envelope(), "sites": sites_list(ix), "categories": categories(ix), "contacts": contacts,
            "assignments": assignments}
