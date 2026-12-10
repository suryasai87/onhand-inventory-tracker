"""Read views on the synthetic snapshot (the same functions serve every tier)."""
import datetime as dt

from backend.inventory import rules, views
from conftest import ANCHOR


def test_positions_and_filters(snap):
    out = views.positions_view(snap)
    assert out["source"] == "synthetic" and len(out["rows"]) == 48
    breached = views.positions_view(snap, status="breached")["rows"]
    assert {r["status"] for r in breached} <= set(rules.BREACHES) and len(breached) == 6
    assert all(r["open_alert"] for r in breached)
    ral = views.positions_view(snap, site_id="S-RAL")["rows"]
    assert ral and all(r["site_id"] == "S-RAL" for r in ral)
    assert views.positions_view(snap, q="metformin")["rows"][0]["sku"] == "100045871"
    row = next(r for r in out["rows"] if (r["site_id"], r["material_id"]) == ("S-RAL", "M-1001"))
    assert row["owner"]["full_name"] == "Owen Gallagher"            # category override (API) beats the site default
    other = next(r for r in out["rows"] if (r["site_id"], r["material_id"]) == ("S-RAL", "M-2001"))
    assert other["owner"]["full_name"] == "Priya Natarajan"
    assert out["categories"][0] == "API"


def test_overview_kpis_match_rows(snap):
    o = views.overview_view(snap, {"mode": "redirect", "redirect_to": None, "ready": False, "channel": "OUTBOX",
                                   "last_error": None, "last_dispatch_at": None})
    rows = views.positions_view(snap)["rows"]
    k = o["kpis"]
    assert k["positions"] == len(rows) and k["sites"] == 6
    assert k["below_threshold"] == sum(1 for r in rows if r["status"] in rules.BREACHES)
    assert k["stockouts"] == 1 and k["critical"] == 3 and k["awaiting_approval"] == 2
    assert sum(s["positions"] for s in o["sites"]) == len(rows)
    assert [h["status"] for h in o["hot_list"]][0] == "STOCKOUT"
    assert o["dispatch"]["pending"] == 0 and len(o["activity"]) <= 25


def test_position_detail_history(snap):
    d = views.position_detail(snap, "S-IND", "M-3001")
    assert len(d["history"]) == 60
    assert d["history"][-1]["on_hand"] == d["position"]["on_hand"]
    assert d["history"][-1]["date"] == ANCHOR.date().isoformat()
    assert d["routing"]["approver"]["full_name"] == "Kenji Watanabe"
    assert d["position"]["status"] == "CRITICAL" and d["position"]["open_request"]["status"] == "ORDERED"
    assert views.position_detail(snap, "S-XXX", "M-0") is None


def test_alerts_requests_and_drafts(snap):
    open_ = views.alerts_view(snap)
    assert open_["counts"]["OPEN"] + open_["counts"]["ACKNOWLEDGED"] == len(open_["rows"]) == 6
    assert open_["rows"][0]["severity"] == "STOCKOUT"
    assert len(views.alerts_view(snap, "all")["rows"]) == len(snap.rows("inventory_alert"))
    assert all(a["status"] == "RESOLVED" for a in views.alerts_view(snap, "RESOLVED")["rows"])
    reqs = views.requests_view(snap, actor_email="kenji.watanabe@example.com")
    assert {r["status"] for r in reqs["rows"]} == {"DRAFT", "SUBMITTED", "ORDERED"}
    for r in reqs["rows"]:     # Kenji approves for Indianapolis only
        assert r["can_approve"] == (r["status"] == "SUBMITTED" and r["site_id"] == "S-IND")
    assert all(r["can_approve"] == (r["status"] == "SUBMITTED")
               for r in views.requests_view(snap, actor_email="x@example.org", is_admin=True)["rows"])
    alert = next(a for a in snap.rows("inventory_alert") if a["status"] != "RESOLVED" and not a["request_id"])
    draft = views.request_draft(snap, None, None, alert["alert_id"])
    assert draft["position"]["material_id"] == alert["material_id"] and draft["existing_open_request"] is None
    assert draft["suggested_qty"] > 0 and draft["alert"]["alert_id"] == alert["alert_id"]
    busy = views.request_draft(snap, "S-IND", "M-3001", None)
    assert busy["existing_open_request"]["status"] == "ORDERED"


def test_notifications_and_routing(snap):
    n = views.notifications_view(snap, limit=10)
    assert len(n["rows"]) == 10 and n["counts"]["SIMULATED"] == len(snap.rows("notification"))
    r = views.routing_view(snap)
    assert len(r["contacts"]) == 21 and any(a["category"] is None for a in r["assignments"])
    assert any(a["category"] == "API" for a in r["assignments"])


def test_history_from_a_short_ledger():
    t0 = dt.datetime(2026, 12, 1, 12, tzinfo=dt.timezone.utc)
    mv = [{"created_at": t0, "movement_id": 1, "qty": -10, "on_hand_after": 90, "movement_type": "GOODS_ISSUE"},
          {"created_at": t0 + dt.timedelta(days=2), "movement_id": 2, "qty": 50, "on_hand_after": 140,
           "movement_type": "GOODS_RECEIPT"}]
    h = views.history(mv, 140, dt.date(2026, 12, 9), days=10)
    by = {p["date"]: p for p in h}
    assert by["2026-11-30"]["on_hand"] == 100 and by["2026-12-01"]["on_hand"] == 90
    assert by["2026-12-01"]["issued"] == 10 and by["2026-12-03"]["received"] == 50 and h[-1]["on_hand"] == 140
