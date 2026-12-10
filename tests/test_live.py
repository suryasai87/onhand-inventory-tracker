"""Live integration tests against Lakebase (scratch schema ``oit_test``, dropped afterwards) and the SQL warehouse
over the UC catalog. Run: ``scripts/test.sh -m live`` (needs a CLI login; profile ``OIT_TEST_PROFILE``, default
DEFAULT; OIT_TEST_WAREHOUSE required). Email delivery is disabled, so the dispatcher records SIMULATED with the reason."""
from __future__ import annotations

import os

import pytest

pytestmark = pytest.mark.live

PROFILE = os.environ.get("OIT_TEST_PROFILE", "DEFAULT")
SCHEMA = "oit_test"


@pytest.fixture(scope="module")
def live():
    if not os.environ.get("OIT_TEST_WAREHOUSE"):
        pytest.skip("set OIT_TEST_WAREHOUSE (and OIT_TEST_PROJECT / OIT_TEST_CATALOG) to run the live suite")
    from databricks.sdk import WorkspaceClient

    me = WorkspaceClient(profile=PROFILE).current_user.me().user_name.lower()
    env = {"OIT_PROFILE": PROFILE, "OIT_APP_SCHEMA": SCHEMA, "OIT_DISPATCH_ENABLED": "false", "OIT_BACKGROUND": "false",
           "OIT_LOCAL_USER": me, "OIT_PLATFORM_ADMINS": me, "OIT_LAKEBASE_USER": me,
           "OIT_LAKEBASE_PROJECT": os.environ.get("OIT_TEST_PROJECT", "onhand-inventory-tracker"),
           "OIT_WAREHOUSE_ID": os.environ["OIT_TEST_WAREHOUSE"],
           "OIT_UC_CATALOG": os.environ.get("OIT_TEST_CATALOG", "onhand_inventory_lb")}
    old = {k: os.environ.get(k) for k in env}
    os.environ.update(env)
    os.environ.pop("OIT_FORCE_TIER", None)
    from backend.core import lakebase, migrations
    from backend.core.config import reset_settings
    from backend.inventory import migration, seed, snapshot  # noqa: F401

    reset_settings()
    with lakebase.connection() as conn:
        conn.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
    migrations._state.update(status="pending")
    assert migrations.run_all()["status"] == "ok"
    assert seed.seed_if_empty()["seeded"]
    snapshot.invalidate()
    yield me
    with lakebase.connection() as conn:
        conn.execute(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE")
    for k, v in old.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    reset_settings()
    lakebase.close_all()


def _actor(email):
    from backend.core.identity import Actor

    return Actor(email=email)


def _q(sql, params=None):
    from backend.core import lakebase

    with lakebase.connection() as conn:
        return lakebase.fetch_all(conn, sql, params)


def _usable(site, mat):
    r = _q("SELECT on_hand - allocated AS u FROM inventory_position WHERE site_id = %s AND material_id = %s", (site, mat))
    return float(r[0]["u"])


def _th(site, mat):
    return _q("SELECT * FROM inventory_threshold WHERE site_id = %s AND material_id = %s", (site, mat))[0]


def test_breach_opens_alert_drafts_request_and_routes_email(live):
    from backend.inventory import service

    site, mat = "S-RAL", "M-1001"                       # Metformin API: SUGGEST policy, API-category owner override
    t = _th(site, mat)
    qty = _usable(site, mat) - float(t["reorder_point"]) + 10
    res = service.post_movement(_actor(live), site, mat, "GOODS_ISSUE", qty, reference="WO-LIVE-1")
    kinds = [e["kind"] for e in res["events"]]
    assert kinds[:2] == ["movement", "alert.opened"] and "request.created" in kinds and "email.queued" in kinds
    pos = res["positions"][0]
    assert pos["status"] == "LOW" and pos["open_request"]["status"] == "DRAFT"
    n = _q("SELECT * FROM notification WHERE alert_id = %s", (pos["open_alert"]["alert_id"],))
    assert [x["kind"] for x in n] == ["LOW_STOCK"] and n[0]["intended_recipient"] == "owen.gallagher@example.com"
    assert "drafted" in n[0]["row_request"] and n[0]["row_link"].endswith(f"/replenishment?focus={pos['open_request']['request_id']}")

    # deeper: below safety stock → escalated, owner + site director emailed
    qty2 = _usable(site, mat) - float(t["safety_stock"]) + 5
    res2 = service.post_movement(_actor(live), site, mat, "GOODS_ISSUE", qty2, reference="WO-LIVE-2")
    assert "alert.escalated" in [e["kind"] for e in res2["events"]]
    n2 = _q("SELECT kind, intended_recipient FROM notification WHERE alert_id = %s ORDER BY created_at",
            (pos["open_alert"]["alert_id"],))
    assert [x["kind"] for x in n2] == ["LOW_STOCK", "CRITICAL_STOCK", "ESCALATION"]
    assert n2[2]["intended_recipient"] == "dana.whitfield@example.com"


def test_issue_more_than_on_hand_is_refused(live):
    from backend.core.errors import ValidationFailed
    from backend.inventory import service

    with pytest.raises(ValidationFailed):
        service.post_movement(_actor(live), "S-RAL", "M-2002", "GOODS_ISSUE", _usable("S-RAL", "M-2002") + 10_000)


def test_request_lifecycle_with_versions_roles_and_receipt(live):
    from backend.core.errors import Conflict, Forbidden
    from backend.inventory import service

    req = _q("SELECT * FROM replenishment_request WHERE site_id = 'S-RAL' AND material_id = 'M-1001' AND status = 'DRAFT'")[0]
    rid = req["request_id"]
    with pytest.raises(Conflict):
        service.submit_request(_actor(live), rid, req["version"] + 5)                # stale version
    service.submit_request(_actor(live), rid, req["version"])
    mail = _q("SELECT intended_recipient FROM notification WHERE request_id = %s AND kind = 'REPLENISHMENT_SUBMITTED'", (rid,))
    assert mail and mail[0]["intended_recipient"] == "marcus.bell@example.com"       # Raleigh approver
    v = _q("SELECT version FROM replenishment_request WHERE request_id = %s", (rid,))[0]["version"]
    with pytest.raises(Forbidden):
        service.approve_request(_actor("someone@corp.example.org"), rid, v, None)
    service.approve_request(_actor(live), rid, v, "ok")
    r = _q("SELECT * FROM replenishment_request WHERE request_id = %s", (rid,))[0]
    assert r["status"] == "ORDERED" and r["po_number"] and r["expected_receipt_date"]
    with pytest.raises(Conflict):
        service.cancel_request(_actor(live), rid, r["version"], "too late")          # PO issued
    res = service.receive_request(_actor(live), rid, None)
    kinds = [e["kind"] for e in res["events"]]
    assert "request.received" in kinds and "alert.resolved" in kinds
    assert _q("SELECT status FROM replenishment_request WHERE request_id = %s", (rid,))[0]["status"] == "RECEIVED"
    assert _q("SELECT count(*) AS n FROM inventory_alert WHERE site_id = 'S-RAL' AND material_id = 'M-1001' "
              "AND status <> 'RESOLVED'")[0]["n"] == 0
    assert _q("SELECT count(*) AS n FROM notification WHERE request_id = %s AND kind = 'REPLENISHMENT_RECEIVED'",
              (rid,))[0]["n"] == 1


def test_duplicate_open_request_is_409(live):
    from backend.core.errors import Conflict
    from backend.inventory import service

    with pytest.raises(Conflict) as exc:
        service.create_request(_actor(live), {"site_id": "S-IND", "material_id": "M-3001", "qty": 10000})
    assert exc.value.code == "already_open"


def test_auto_submit_and_notify_only_policies(live):
    from backend.inventory import service

    # cartons at Pune: C-class → AUTO_SUBMIT
    t = _th("S-PNQ", "M-4001")
    assert t["replenishment_mode"] == "AUTO_SUBMIT"
    service.post_movement(_actor(live), "S-PNQ", "M-4001", "GOODS_ISSUE",
                          _usable("S-PNQ", "M-4001") - float(t["reorder_point"]) + 100)
    r = _q("SELECT * FROM replenishment_request WHERE site_id = 'S-PNQ' AND material_id = 'M-4001' AND status = 'SUBMITTED'")
    assert r and r[0]["trigger"] == "AUTO_THRESHOLD"
    assert _q("SELECT count(*) AS n FROM notification WHERE request_id = %s AND kind = 'REPLENISHMENT_SUBMITTED'",
              (r[0]["request_id"],))[0]["n"] == 1
    # tablet punch set at Raleigh: NOTIFY_ONLY → email, no request
    t2 = _th("S-RAL", "M-6001")
    assert t2["replenishment_mode"] == "NOTIFY_ONLY"
    qty = max(1.0, _usable("S-RAL", "M-6001") - float(t2["reorder_point"]))
    service.post_movement(_actor(live), "S-RAL", "M-6001", "GOODS_ISSUE", qty)
    assert not _q("SELECT 1 FROM replenishment_request WHERE site_id = 'S-RAL' AND material_id = 'M-6001' "
                  "AND status IN ('DRAFT', 'SUBMITTED', 'ORDERED')")
    note = _q("SELECT row_request, row_link FROM notification WHERE site_id = 'S-RAL' AND material_id = 'M-6001' "
              "AND channel <> 'SEED' ORDER BY created_at DESC LIMIT 1")[0]
    assert note["row_request"].startswith("Not raised yet") and "/replenishment/new?alert_id=AL-" in note["row_link"]


def test_threshold_change_is_governed_and_audited(live):
    from backend.core.errors import Forbidden
    from backend.inventory import service

    t = _th("S-TUA", "M-5002")
    body = {k: float(t[k]) for k in ("safety_stock", "reorder_point", "max_level", "min_order_qty", "order_multiple")}
    body.update(lead_time_days=int(t["lead_time_days"]), replenishment_mode=t["replenishment_mode"], reason="seasonal")
    with pytest.raises(Forbidden):
        service.update_threshold(_actor("someone@corp.example.org"), "S-TUA", "M-5002", body)
    body["reorder_point"] = float(t["reorder_point"]) * 2
    body["max_level"] = max(float(t["max_level"]), body["reorder_point"] * 1.5)
    out = service.update_threshold(_actor(live), "S-TUA", "M-5002", body)
    assert out["position"]["reorder_point"] == body["reorder_point"]
    assert out["position"]["status"] in ("LOW", "CRITICAL")                        # raising the ROP breaches it
    assert _q("SELECT count(*) AS n FROM audit_event WHERE action = 'threshold.update' AND entity_id = 'S-TUA/M-5002'")[0]["n"] == 1


def test_dispatcher_simulates_when_delivery_is_disabled(live):
    from backend.notify import dispatcher

    assert dispatcher.dispatch_once("stock") >= 1
    left = _q("SELECT count(*) AS n FROM notification WHERE channel_group = 'stock' AND status = 'PENDING' "
              "AND created_at < now() - interval '10 seconds'")[0]["n"]
    sim = _q("SELECT reason FROM notification WHERE status = 'SIMULATED' AND channel = 'OUTBOX' LIMIT 1")
    assert left == 0 and sim and "disabled" in sim[0]["reason"]


def test_routing_change_reroutes_the_next_email(live):
    from backend.inventory import admin_ops, service

    admin_ops.set_assignment(_actor(live), {"site_id": "S-JUN", "category": None, "responsibility": "ALERT_OWNER",
                                            "contact_id": "C-18", "reason": "cover for vacation"})
    t = _th("S-JUN", "M-7001")
    service.post_movement(_actor(live), "S-JUN", "M-7001", "GOODS_ISSUE",
                          _usable("S-JUN", "M-7001") - float(t["reorder_point"]) + 1000)
    n = _q("SELECT intended_recipient FROM notification WHERE site_id = 'S-JUN' AND material_id = 'M-7001' "
           "AND channel <> 'SEED' ORDER BY created_at DESC LIMIT 1")
    assert n[0]["intended_recipient"] == "isabel.santiago@example.com"


def test_admin_guards(live):
    from backend.core.errors import Conflict, Forbidden
    from backend.platform import admins

    with pytest.raises(Conflict):
        admins.revoke(_actor(live), live, "nope")                                     # the deployer stays
    admins.grant(_actor(live), "second.admin@corp.example.org", "demo cover")
    assert any(r["email"] == "second.admin@corp.example.org" and r["removable"] for r in admins.admin_rows())
    with pytest.raises(Forbidden):
        admins.grant(_actor("someone@corp.example.org"), "x@corp.example.org", "nope")
    admins.revoke(_actor(live), "second.admin@corp.example.org", "cover over")
    assert all(r["email"] != "second.admin@corp.example.org" for r in admins.admin_rows())


def test_warehouse_tier_reads_the_same_rows_through_uc(live):
    from backend.core.config import reset_settings
    from backend.inventory import snapshot, views

    lb = snapshot.load(use_cache=False)
    os.environ["OIT_FORCE_TIER"] = "warehouse"
    reset_settings()
    try:
        wh = snapshot.load(use_cache=False)
    finally:
        os.environ.pop("OIT_FORCE_TIER", None)
        reset_settings()
    assert lb.source == "lakebase" and wh.source == "warehouse", wh.degraded_reason
    a, b = views.Index(lb).rows(), views.Index(wh).rows()
    assert set(a) == set(b)
    for k in a:
        assert a[k]["status"] == b[k]["status"] and abs(a[k]["usable"] - b[k]["usable"]) < 1e-6
