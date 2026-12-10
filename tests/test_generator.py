"""The synthetic network is deterministic, internally consistent and carries the planted demo states."""
from collections import defaultdict

from backend.inventory import generator, rules
from conftest import ANCHOR


def _key(r):
    return (r["site_id"], r["material_id"])


def test_deterministic(dataset):
    again = generator.generate(ANCHOR)
    for t in ("inventory_position", "inventory_movement", "inventory_alert", "replenishment_request", "notification"):
        assert again[t] == dataset[t], t


def test_thresholds_valid_and_one_per_position(dataset):
    pos = {_key(p) for p in dataset["inventory_position"]}
    th = {_key(t): t for t in dataset["inventory_threshold"]}
    assert pos == set(th) and len(pos) == len(generator.POSITIONS)
    for t in th.values():
        assert rules.validate_thresholds(t["safety_stock"], t["reorder_point"], t["max_level"], t["min_order_qty"],
                                         t["order_multiple"], t["lead_time_days"]) == [], t


def test_ledger_chains_to_the_current_on_hand(dataset):
    by = defaultdict(list)
    for m in dataset["inventory_movement"]:
        by[_key(m)].append(m)
    adu = {(s, m): a for s, m, a, _ in generator.POSITIONS}
    for p in dataset["inventory_position"]:
        ms = sorted(by[_key(p)], key=lambda m: m["movement_id"])
        if not ms:                       # a slow-moving spare may not move at all in 60 days
            assert adu[_key(p)] < 0.1, p
            continue
        level = ms[0]["on_hand_after"] - ms[0]["qty"]
        for m in ms:
            level = round(level + m["qty"], 3)
            assert abs(level - m["on_hand_after"]) < 1e-6
            assert m["on_hand_after"] >= 0
        assert abs(ms[-1]["on_hand_after"] - p["on_hand"]) < 1e-6
        assert all(m["created_at"] < ANCHOR for m in ms)          # history ends yesterday


def test_planted_states(dataset):
    th = {_key(t): t for t in dataset["inventory_threshold"]}
    pos = {_key(p): p for p in dataset["inventory_position"]}
    open_alerts = {_key(a): a for a in dataset["inventory_alert"] if a["status"] != "RESOLVED"}
    open_reqs = {_key(r): r for r in dataset["replenishment_request"] if r["status"] in ("DRAFT", "SUBMITTED", "ORDERED")}
    for key, plant in generator.PLANTED.items():
        t, p = th[key], pos[key]
        status = rules.classify(p["on_hand"] - p["allocated"], t["safety_stock"], t["reorder_point"], t["max_level"])
        assert status == plant["status"], key
        assert t["replenishment_mode"] == plant["mode"], key
        assert open_alerts[key]["status"] == plant["alert"], key
        if plant["request"] is None:
            assert key not in open_reqs
        else:
            assert open_reqs[key]["status"] == plant["request"], key
    for key in generator.NEAR_THRESHOLD:
        t, p = th[key], pos[key]
        assert rules.classify(p["on_hand"] - p["allocated"], t["safety_stock"], t["reorder_point"], t["max_level"]) == "OK"
    breached = [k for k in pos if rules.classify(pos[k]["on_hand"] - pos[k]["allocated"], th[k]["safety_stock"],
                                                 th[k]["reorder_point"], th[k]["max_level"]) in rules.BREACHES]
    assert set(breached) == set(generator.PLANTED) == set(open_alerts)


def test_links_are_consistent(dataset):
    alerts = {a["alert_id"] for a in dataset["inventory_alert"]}
    reqs = {r["request_id"] for r in dataset["replenishment_request"]}
    assert all(r["alert_id"] in alerts for r in dataset["replenishment_request"] if r["alert_id"])
    assert all(a["request_id"] in reqs for a in dataset["inventory_alert"] if a["request_id"])
    for n in dataset["notification"]:
        assert n["status"] == "SIMULATED" and n["channel"] == "SEED"          # seeded history is never delivered
        assert n["alert_id"] is None or n["alert_id"] in alerts
        assert n["request_id"] is None or n["request_id"] in reqs
    pos = [r["po_number"] for r in dataset["replenishment_request"] if r["po_number"]]
    assert len(pos) == len(set(pos))
    assert len({a["alert_id"] for a in dataset["inventory_alert"]}) == len(dataset["inventory_alert"])


def test_contacts_use_the_reserved_example_domain(dataset):
    assert all(c["email"].endswith("@example.com") for c in dataset["contact"])
    assert len({c["email"] for c in dataset["contact"]}) == len(dataset["contact"])
    assert generator.email_for("Niamh O'Sullivan") == "niamh.osullivan@example.com"


def test_routing_covers_every_site(dataset):
    have = {(r["site_id"], r["responsibility"]) for r in dataset["site_responsibility"] if r["category"] == "*"}
    for s in dataset["site"]:
        for resp in ("ALERT_OWNER", "APPROVER", "ESCALATION"):
            assert (s["site_id"], resp) in have


def test_scenarios_cross_the_threshold(snap):
    from backend.inventory import views

    rows = views.Index(snap).rows()
    for sc in generator.SCENARIOS:
        lines = generator.scenario_lines(sc, rows)
        assert lines, sc["scenario_id"]
        for line in lines:
            p = rows[(sc["site_id"], line["material_id"])]
            after = p["usable"] - line["qty"]
            assert line["qty"] <= p["usable"]
            limit = p["safety_stock"] if sc["severity"] == "CRITICAL" else p["reorder_point"]
            assert after <= limit, (sc["scenario_id"], line, p["usable"], limit)


def test_seeded_drafts_match_the_current_recommendation(snap):
    """A fresh seed is quiet: the first sweep must not re-size the tracker's own drafts."""
    from backend.inventory import views

    ix = views.Index(snap)
    drafts = [r for r in ix.open_request.values() if r["status"] == "DRAFT" and r["trigger"] == "SUGGESTED"]
    assert drafts
    for r in drafts:
        a = ix.assessment((r["site_id"], r["material_id"]))
        assert a.recommended_qty <= r["qty"] + 1e-9, (r["request_id"], a.recommended_qty, r["qty"])
