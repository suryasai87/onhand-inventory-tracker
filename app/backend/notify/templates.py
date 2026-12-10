"""Email content — pure functions.

Each queued notification stores (a) a per-email subject + HTML body for the in-app preview and (b) the ``row_*``
cells the Databricks SQL alert renders in the real email (``{{QUERY_RESULT_TABLE}}`` over ``v_email_dispatch``).
One real email carries every row of a recipient's batch, so the cells are snapshotted at queue time: the email
shows what was true when the threshold was crossed.
"""
from __future__ import annotations

import datetime as dt
import html
from typing import Any

STOCK_GROUP = "stock"
REPLENISHMENT_GROUP = "replenishment"

GROUP_OF = {
    "LOW_STOCK": STOCK_GROUP, "CRITICAL_STOCK": STOCK_GROUP, "STOCKOUT": STOCK_GROUP, "ESCALATION": STOCK_GROUP,
    "TEST": STOCK_GROUP, "REPLENISHMENT_SUBMITTED": REPLENISHMENT_GROUP, "REPLENISHMENT_ORDERED": REPLENISHMENT_GROUP,
    "REPLENISHMENT_REJECTED": REPLENISHMENT_GROUP, "REPLENISHMENT_RECEIVED": REPLENISHMENT_GROUP,
}
KIND_FOR_STATUS = {"LOW": "LOW_STOCK", "CRITICAL": "CRITICAL_STOCK", "STOCKOUT": "STOCKOUT"}

# Alias lists of the two SQL alerts' result tables (column of v_email_dispatch → header in the email)
ALERT_COLUMNS = {
    STOCK_GROUP: [("event", "Event"), ("site", "Site"), ("material", "Material"), ("usable_on_hand", "Usable on hand"),
                  ("threshold", "Reorder point / safety stock"), ("days_of_cover", "Days of cover"),
                  ("replenishment", "Replenishment"), ("responsible", "Responsible person"), ("link", "Open in tracker")],
    REPLENISHMENT_GROUP: [("event", "Event"), ("site", "Site"), ("material", "Material"), ("usable_on_hand", "Quantity"),
                          ("threshold", "Stock position"), ("days_of_cover", "Need by"), ("replenishment", "Request"),
                          ("responsible", "Responsible person"), ("link", "Open in tracker")],
}
ALERT_TITLES = {STOCK_GROUP: "low-stock emails", REPLENISHMENT_GROUP: "replenishment emails"}
ALERT_SUBJECTS = {
    STOCK_GROUP: "[On-hand inventory] {{QUERY_RESULT_VALUE}} item(s) below threshold - action needed",
    REPLENISHMENT_GROUP: "[Replenishment] {{QUERY_RESULT_VALUE}} request update(s) for you",
}
ALERT_INTROS = {
    STOCK_GROUP: "On-hand inventory has fallen below its threshold at a site you are responsible for.",
    REPLENISHMENT_GROUP: "A replenishment request you are responsible for needs your attention or has moved on.",
}


def qty(value: float | None, uom: str = "") -> str:
    if value is None:
        return "–"
    v = float(value)
    text = f"{v:,.0f}" if abs(v) >= 100 or v == int(v) else f"{v:,.1f}"
    return f"{text} {uom}".strip()


def money(value: float | None) -> str:
    return "–" if value is None else f"${float(value):,.0f}"


def site_label(site: dict) -> str:
    return f"{site['name']} ({site['site_code']})"


def material_label(material: dict) -> str:
    return f"{material['description']} · {material['sku']}"


def link(app_url: str | None, path: str) -> str:
    return f"{app_url.rstrip('/')}{path}" if app_url else path


def cover_text(days: float | None, stockout: dt.date | None, lead_time_days: int | None = None,
               before_receipt: bool = False) -> str:
    if days is None:
        return "no recent usage"
    out = f"{days:,.1f} days"
    if stockout is not None:
        out += f" (stockout ~{stockout.isoformat()}"
        if before_receipt and lead_time_days:
            out += f", inside the {lead_time_days}-day lead time"
        out += ")"
    return out


EVENT_TEXT = {
    "LOW_STOCK": "LOW - below reorder point",
    "CRITICAL_STOCK": "CRITICAL - below safety stock",
    "STOCKOUT": "STOCKOUT - no usable stock",
    "REPLENISHMENT_SUBMITTED": "Approval needed",
    "REPLENISHMENT_ORDERED": "Approved - PO issued",
    "REPLENISHMENT_REJECTED": "Rejected",
    "REPLENISHMENT_RECEIVED": "Goods received",
    "TEST": "Test email",
}


def stock_subject(kind: str, site: dict, material: dict, severity: str | None = None) -> str:
    m, s = material["description"], site["name"]
    return {
        "LOW_STOCK": f"[Low stock] {m} at {s} is below its reorder point",
        "CRITICAL_STOCK": f"[Critical] {m} at {s} is below safety stock",
        "STOCKOUT": f"[Stockout] {m} at {s} has no usable stock",
        "ESCALATION": f"[Escalation · {severity or 'CRITICAL'}] {m} at {s}",
    }[kind]


def request_subject(kind: str, req: dict, site: dict, material: dict) -> str:
    rid, m, s = req["request_id"], material["description"], site["name"]
    return {
        "REPLENISHMENT_SUBMITTED": f"[Approval needed] {rid} · {qty(req['qty'], material['uom'])} {m} for {s}",
        "REPLENISHMENT_ORDERED": f"[PO issued] {rid} → PO {req.get('po_number') or '–'} · {m} for {s}",
        "REPLENISHMENT_REJECTED": f"[Rejected] {rid} · {m} for {s}",
        "REPLENISHMENT_RECEIVED": f"[Received] {rid} · {m} at {s}",
    }[kind]


def stock_rows(kind: str, *, site: dict, material: dict, usable: float, reorder_point: float, safety_stock: float,
               days_of_cover: float | None, stockout: dt.date | None, request_text: str, link_url: str,
               severity: str | None = None, lead_time_days: int | None = None,
               before_receipt: bool = False) -> dict[str, str]:
    event = EVENT_TEXT.get(kind) or f"ESCALATION - {severity or 'CRITICAL'}"
    return {"row_event": event, "row_site": site_label(site), "row_material": material_label(material),
            "row_stock": qty(usable, material["uom"]),
            "row_threshold": f"ROP {qty(reorder_point)} / SS {qty(safety_stock)} {material['uom']}",
            "row_cover": cover_text(days_of_cover, stockout, lead_time_days, before_receipt), "row_request": request_text,
            "row_link": link_url}


def request_rows(kind: str, *, req: dict, site: dict, material: dict, usable: float, reorder_point: float,
                 link_url: str) -> dict[str, str]:
    status = {"REPLENISHMENT_SUBMITTED": "SUBMITTED", "REPLENISHMENT_ORDERED": f"ORDERED · PO {req.get('po_number') or '–'}",
              "REPLENISHMENT_REJECTED": "REJECTED", "REPLENISHMENT_RECEIVED": "RECEIVED"}[kind]
    who = req.get("decided_by") if kind in ("REPLENISHMENT_ORDERED", "REPLENISHMENT_REJECTED") else req.get("requested_by")
    need = req.get("need_by_date")
    eta = req.get("expected_receipt_date")
    need_text = (f"ETA {eta.isoformat()}" if (kind == "REPLENISHMENT_ORDERED" and eta)
                 else (need.isoformat() if isinstance(need, dt.date) else str(need or "–")))
    return {"row_event": EVENT_TEXT[kind], "row_site": site_label(site), "row_material": material_label(material),
            "row_stock": f"{qty(req.get('received_qty') if kind == 'REPLENISHMENT_RECEIVED' and req.get('received_qty') else req['qty'], material['uom'])}"
                         f" ({money(req['qty'] * (req.get('unit_cost') or 0))})",
            "row_threshold": f"usable {qty(usable, material['uom'])} / ROP {qty(reorder_point)}",
            "row_cover": need_text, "row_request": f"{req['request_id']} · {status}" + (f" by {who}" if who else ""),
            "row_link": link_url}


def _esc(text: Any) -> str:
    return html.escape("" if text is None else str(text))


def body_html(kind: str, subject: str, rows: dict[str, str], recipient_name: str | None, recipient_email: str,
              company: str, note: str | None = None) -> str:
    """The in-app preview: the same cells the real email's table shows, plus framing."""
    group = GROUP_OF.get(kind, STOCK_GROUP)
    headers = ALERT_COLUMNS[group]
    cells = {"event": rows.get("row_event"), "site": rows.get("row_site"), "material": rows.get("row_material"),
             "usable_on_hand": rows.get("row_stock"), "threshold": rows.get("row_threshold"),
             "days_of_cover": rows.get("row_cover"), "replenishment": rows.get("row_request"),
             "responsible": f"{recipient_name} <{recipient_email}>" if recipient_name else recipient_email,
             "link": rows.get("row_link")}
    head = "".join(f'<th style="text-align:left;padding:6px 10px;border-bottom:2px solid #d0d7de;font-size:12px">{_esc(h)}</th>'
                   for _, h in headers)
    body = "".join(
        f'<td style="padding:6px 10px;border-bottom:1px solid #eaeef2;font-size:13px">'
        + (f'<a href="{_esc(cells[c])}">{_esc(cells[c])}</a>' if c == "link" and cells[c] else _esc(cells[c])) + "</td>"
        for c, _ in headers)
    greeting = f"Hello {_esc(recipient_name.split()[0])}," if recipient_name else "Hello,"
    extra = f"<p>{_esc(note)}</p>" if note else ""
    return (
        '<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2328;max-width:900px">'
        f'<p style="font-size:12px;color:#57606a">Subject: <b>{_esc(subject)}</b></p>'
        f"<p>{greeting}</p><p>{_esc(ALERT_INTROS[group])}</p>{extra}"
        f'<table style="border-collapse:collapse;width:100%"><thead><tr>{head}</tr></thead><tbody><tr>{body}</tr></tbody></table>'
        '<p style="margin-top:16px">Open the tracker from the last column to acknowledge the alert or raise / approve the '
        "replenishment request.</p>"
        f'<p style="font-size:11px;color:#57606a">Sent by the On-hand Inventory Tracker ({_esc(company)}, synthetic demo data) '
        "through a Databricks SQL alert evaluated by a one-time Databricks job run. One email carries every row queued for "
        "the same recipient within the coalescing window.</p></div>")


def alert_body(group: str, app_url: str | None, company: str) -> str:
    """``custom_body`` of the Databricks SQL alert (static; the rows arrive via {{QUERY_RESULT_TABLE}})."""
    tracker = link(app_url, "/alerts" if group == STOCK_GROUP else "/replenishment")
    return (
        '<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2328">'
        f"<p><b>{_esc(ALERT_INTROS[group])}</b></p>"
        "{{QUERY_RESULT_TABLE}}"
        f'<p>Open the On-hand Inventory Tracker: <a href="{_esc(tracker)}">{_esc(tracker)}</a> '
        "(each row also links to its alert or request).</p>"
        f'<p style="font-size:11px;color:#57606a">{_esc(company)} · synthetic demo data · sent by the tracker\'s '
        "Databricks App through this Databricks SQL alert.</p></div>")


def alert_query(group: str, view_ref: str) -> str:
    cols = ",\n       ".join(f"{c} AS `{alias}`" for c, alias in ALERT_COLUMNS[group])
    return (f"SELECT count(*) OVER () AS items,\n       {cols}\nFROM {view_ref}\n"
            f"WHERE channel_group = '{group}'\nORDER BY queued_at")
