"""API contract on the synthetic tier: reads never 5xx, writes fail loudly in the documented order."""
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
READS = ["/api/health", "/api/me", "/api/overview", "/api/positions", "/api/positions?status=breached",
         "/api/positions/S-IND/M-3001", "/api/alerts", "/api/alerts?status=all", "/api/requests", "/api/requests?status=all",
         "/api/requests/draft?site_id=S-RAL&material_id=M-2003", "/api/notifications", "/api/scenarios", "/api/routing",
         "/api/settings/delivery", "/api/audit", "/api/data-model", "/api/platform/resources"]


@pytest.fixture()
def client():
    import app as appmod

    return TestClient(appmod.app)


@pytest.mark.parametrize("path", READS)
def test_reads_answer_200_with_an_envelope(client, path):
    r = client.get(path)
    assert r.status_code == 200, r.text
    body = r.json()
    if path not in ("/api/health", "/api/me", "/api/platform/resources"):
        assert body["source"] == "synthetic" and body["degraded_reason"]


def test_unknown_position_is_404(client):
    r = client.get("/api/positions/S-XXX/M-0")
    assert r.status_code == 404 and r.json()["code"] == "not_found"


def test_validation_comes_before_the_store(client):
    r = client.post("/api/movements", json={"site_id": "S-RAL", "material_id": "M-1001", "movement_type": "GOODS_ISSUE",
                                            "qty": 0})
    assert r.status_code == 400
    r = client.post("/api/movements", json={"site_id": "S-RAL", "material_id": "M-1001", "movement_type": "BOGUS",
                                            "qty": 5})
    assert r.status_code == 400
    r = client.put("/api/thresholds/S-RAL/M-1001", json={"safety_stock": 500, "reorder_point": 400, "max_level": 1000,
                                                       "min_order_qty": 1, "order_multiple": 1, "lead_time_days": 10,
                                                       "replenishment_mode": "SUGGEST", "reason": "tune"})
    assert r.status_code == 400 and r.json()["code"] == "invalid_thresholds"


def test_writes_on_the_synthetic_tier_are_503(client):
    r = client.post("/api/movements", json={"site_id": "S-RAL", "material_id": "M-1001", "movement_type": "GOODS_ISSUE",
                                            "qty": 5})
    assert r.status_code == 503 and r.json()["code"] == "store_unavailable"
    assert client.post("/api/scenarios/ral-metformin-campaign/run", json={}).status_code == 503
    assert client.post("/api/scenarios/nope/run", json={}).status_code == 404


def test_admin_only_reads(client):
    assert client.get("/api/admins").status_code == 403                    # planner@example.org is not an admin
    assert client.get("/api/admins", headers={"X-Forwarded-Email": "admin@example.org"}).status_code == 200
    me = client.get("/api/me", headers={"X-Forwarded-Email": "admin@example.org"}).json()
    assert me["is_admin"] and me["admin_source"] == "deployer"


def test_unknown_api_route_is_json_404(client):
    r = client.get("/api/nope")
    assert r.status_code == 404 and r.json()["code"] == "not_found"


def test_data_model_payload_shape(client):
    d = client.get("/api/data-model").json()
    from backend.inventory import schema

    names = {t["full_name"] for t in d["lakebase"]["tables"]}
    assert len(names) == len(schema.TABLES)
    assert all(t in names for dom in d["domains"] for t in dom["tables"])
    assert sorted(t for dom in d["domains"] for t in dom["tables"]) == sorted(names)
    for rel in d["relationships"]:
        assert rel["from_table"] in names and rel["to_table"] in names
    kinds = {n["zone"] for n in d["architecture"]["nodes"]}
    assert kinds == {"outside", "inside"}


def test_no_hard_coded_personal_emails_in_shipped_code():
    pattern = re.compile(r"@databricks\.com")
    hits = []
    for base in (ROOT / "app" / "backend", ROOT / "frontend" / "src", ROOT / "resources"):
        for p in base.rglob("*"):
            if p.is_file() and p.suffix in (".py", ".ts", ".tsx", ".yml", ".json") and "__fixtures__" not in p.parts:
                if pattern.search(p.read_text(errors="ignore")):
                    hits.append(str(p.relative_to(ROOT)))
    assert hits == []
