"""Background work, all daemon threads that never die and never block startup:

1. **bootstrap** — migrations (retried) → seed if empty → Databricks SQL alert objects → start the workers.
2. **sweep** — re-assess every position every ``OIT_SWEEP_INTERVAL_S`` (catches movements that bypass the app).
3. **simulator** (off by default; Settings › Email delivery) — a plant floor that keeps consuming stock and receives
   ordered requests on their expected date, so the whole loop runs hands-free in a kiosk demo.
"""
from __future__ import annotations

import datetime as dt
import logging
import random
import threading
import time
from typing import Any

from backend.core import lakebase, migrations
from backend.core.config import get_settings
from backend.core.identity import Actor
from backend.core.jsonutil import clean
from backend.inventory import migration, seed, service, snapshot  # noqa: F401 — migration registers the DDL
from backend.notify import dispatcher

log = logging.getLogger("oit.background")
RETRY_S = (0, 10, 30, 60, 120, 300)
SIMULATOR = Actor(email="plant-floor-simulator")

state: dict[str, Any] = {"seed": None, "sweep_last_at": None, "sweep_last_result": None, "sim_last_at": None,
                         "started": False}
_lock = threading.Lock()


def _bootstrap() -> None:
    for delay in RETRY_S:
        if delay:
            time.sleep(delay)
        if migrations.run_all().get("status") != "ok":
            continue
        try:
            state["seed"] = seed.seed_if_empty()
            snapshot.invalidate()
            break
        except Exception as exc:  # noqa: BLE001
            log.warning("seed failed: %s", getattr(exc, "detail", exc))
    dispatcher.ensure_objects(force=True)
    dispatcher.start()
    threading.Thread(target=_sweep_loop, name="oit-sweep", daemon=True).start()
    threading.Thread(target=_simulator_loop, name="oit-simulator", daemon=True).start()


def start() -> None:
    with _lock:
        if state["started"]:
            return
        state["started"] = True
    threading.Thread(target=_bootstrap, name="oit-bootstrap", daemon=True).start()


def _sweep_loop() -> None:
    interval = get_settings().sweep_interval_s
    while True:
        time.sleep(interval)
        try:
            res = service.sweep()
            state["sweep_last_at"] = dt.datetime.now(dt.timezone.utc)
            state["sweep_last_result"] = f"{res['assessed']} positions, {len(res['events'])} change(s)"
        except Exception as exc:  # noqa: BLE001
            state["sweep_last_result"] = f"failed: {str(getattr(exc, 'detail', exc))[:160]}"


def _sim_settings() -> dict:
    with lakebase.connection(timeout=5.0) as conn:
        return dispatcher.load_settings(conn)


def simulator_tick(rng: random.Random | None = None) -> dict:
    """One plant-floor tick: receive due POs, then consume a little at a few positions (one pushed toward its ROP)."""
    rng = rng or random.Random()
    snap = snapshot.load(use_cache=False)
    if snap.source != "lakebase":
        return {"skipped": "store not on Lakebase"}
    from backend.inventory import views

    ix = views.Index(snap)
    today = dt.datetime.now(dt.timezone.utc).date()
    received, issued = [], []
    for r in list(ix.open_request.values()):
        eta = r.get("expected_receipt_date")
        if r["status"] == "ORDERED" and eta is not None and eta <= today:
            try:
                service.receive_request(SIMULATOR, r["request_id"], None)
                received.append(r["request_id"])
            except Exception as exc:  # noqa: BLE001
                log.info("simulator receipt %s failed: %s", r["request_id"], getattr(exc, "detail", exc))
    rows = [p for p in ix.rows().values() if p["usable"] > 0 and p["adu"] > 0]
    healthy = [p for p in rows if p["status"] in ("OK", "OVERSTOCK")]
    picks = rng.sample(rows, k=min(2, len(rows)))
    if healthy:
        target = min(healthy, key=lambda p: (p["usable"] - p["reorder_point"]) / max(p["adu"], 1e-9))
        picks.append(target)
    for p in picks:
        gap = max(0.0, p["usable"] - p["reorder_point"])
        qty = max(p["adu"] * rng.uniform(0.3, 0.9), min(gap * rng.uniform(0.25, 0.6), p["adu"] * 3))
        qty = min(round(qty, 0 if p["usable"] >= 10 else 1) or 1.0, p["on_hand"])
        if qty <= 0:
            continue
        try:
            service.post_movement(SIMULATOR, p["site_id"], p["material_id"], "GOODS_ISSUE", float(qty),
                                  reference=f"WO-{p['site_code']}-SIM", note="plant-floor simulator", source="SIMULATOR")
            issued.append(f"{p['site_code']}/{p['sku']}")
        except Exception as exc:  # noqa: BLE001
            log.info("simulator issue failed: %s", getattr(exc, "detail", exc))
    return {"received": received, "issued": issued}


def _simulator_loop() -> None:
    while True:
        try:
            cfg = _sim_settings()
            interval = int(cfg.get("simulator_interval_s") or 45)
            if cfg.get("simulator_enabled"):
                simulator_tick()
                state["sim_last_at"] = dt.datetime.now(dt.timezone.utc)
        except Exception as exc:  # noqa: BLE001
            interval = 60
            log.info("simulator: %s", getattr(exc, "detail", exc))
        time.sleep(max(15, interval))


def public_state() -> dict:
    return {"sweep": {"interval_s": get_settings().sweep_interval_s, "last_run_at": clean(state["sweep_last_at"]),
                      "last_result": state["sweep_last_result"]},
            "sim_last_at": clean(state["sim_last_at"]), "seed": state["seed"]}
