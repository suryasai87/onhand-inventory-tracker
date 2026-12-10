"""Who gets the real email, and what it says."""
import datetime as dt

from backend.notify import delivery, templates as T

BASE = dict(kind="LOW_STOCK", intended="planner@corp.example.org", mode="redirect", redirect_to="presenter@corp.io",
            dispatch_enabled=True, ready=True, not_ready_reason=None, is_workspace_user=lambda e: True,
            sent_last_hour=0, rate_limit_per_hour=30)


def d(**kw):
    return delivery.decide(**{**BASE, **kw})


def test_redirect_mode():
    r = d()
    assert r.deliver_to == "presenter@corp.io" and "meant for planner@corp.example.org" in r.reason
    assert d(redirect_to="").deliver_to is None
    assert d(intended="presenter@corp.io").reason is None


def test_direct_mode():
    assert d(mode="direct", intended="ana@corp.io").deliver_to == "ana@corp.io"
    assert d(mode="direct", intended="priya@example.com").deliver_to is None           # reserved demo domain
    assert d(mode="direct", intended="ana@corp.io", is_workspace_user=lambda e: False).deliver_to is None
    assert "not verified" in d(mode="direct", intended="ana@corp.io", is_workspace_user=lambda e: None).reason


def test_guards_win_in_order():
    assert "disabled" in d(dispatch_enabled=False).reason
    assert "off" in d(mode="off").reason
    assert "not ready" in d(ready=False, not_ready_reason="no warehouse").reason
    assert "Rate limit" in d(sent_last_hour=30).reason
    assert d(kind="TEST", intended="me@corp.io").deliver_to == "me@corp.io"           # tests go to the caller


def test_settings_default_redirects_to_the_deployer():
    s = delivery.merged_settings(None, "deployer@corp.io")
    assert s["mode"] == "redirect" and s["redirect_to"] == "deployer@corp.io" and not s["simulator_enabled"]
    assert delivery.merged_settings({"mode": "bogus"}, None)["mode"] == "redirect"
    assert delivery.reserved("a@example.com") and delivery.reserved("a@mail.example.org") and not delivery.reserved("a@corp.io")


SITE = {"site_id": "S-RAL", "site_code": "RAL", "name": "Raleigh Oral Solids"}
MAT = {"material_id": "M-1", "sku": "100045871", "description": "Metformin HCl API", "uom": "kg", "category": "API"}


def test_stock_rows_and_subjects():
    rows = T.stock_rows("CRITICAL_STOCK", site=SITE, material=MAT, usable=1950, reorder_point=9450, safety_stock=2100,
                        days_of_cover=8.6, stockout=dt.date(2026, 12, 17), request_text="RR-1 drafted",
                        link_url="https://app/x", lead_time_days=35, before_receipt=True)
    assert rows["row_event"].startswith("CRITICAL") and rows["row_stock"] == "1,950 kg"
    assert rows["row_threshold"] == "ROP 9,450 / SS 2,100 kg"
    assert "inside the 35-day lead time" in rows["row_cover"]
    assert T.stock_subject("STOCKOUT", SITE, MAT).startswith("[Stockout] Metformin HCl API at Raleigh")
    assert T.GROUP_OF["REPLENISHMENT_SUBMITTED"] == "replenishment" and T.GROUP_OF["ESCALATION"] == "stock"


def test_request_rows():
    req = {"request_id": "RR-10061", "qty": 6275, "unit_cost": 38.0, "status": "ORDERED", "po_number": "4500012100",
           "decided_by": "boss@corp.io", "requested_by": "tracker (auto)", "need_by_date": dt.date(2026, 12, 20),
           "expected_receipt_date": dt.date(2027, 1, 13)}
    rows = T.request_rows("REPLENISHMENT_ORDERED", req=req, site=SITE, material=MAT, usable=3510, reorder_point=9450,
                          link_url="/r")
    assert rows["row_request"] == "RR-10061 · ORDERED · PO 4500012100 by boss@corp.io"
    assert rows["row_cover"] == "ETA 2027-01-13" and "$238,450" in rows["row_stock"]


def test_body_html_escapes_and_alert_body_keeps_the_table_token():
    html = T.body_html("LOW_STOCK", "<b>x</b>", {"row_site": "<script>"}, "Ana Ruiz", "ana@corp.io", "Co")
    assert "<script>" not in html and "&lt;script&gt;" in html and "Hello Ana," in html
    body = T.alert_body("stock", "https://app", "Co")
    assert "{{QUERY_RESULT_TABLE}}" in body and "https://app/alerts" in body
