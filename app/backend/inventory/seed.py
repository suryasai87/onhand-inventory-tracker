"""Seed (and reset) the app schema from the deterministic generator.

Runs after the migrations at startup when ``site`` is empty, under an advisory lock so two app processes never
seed twice. ``reset()`` (admin: Settings › Reset demo data) truncates the operational tables and seeds again; the
audit trail, admin grants and settings survive a reset.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any

from psycopg.types.json import Jsonb

from backend.core import lakebase
from backend.inventory import generator, schema

log = logging.getLogger("oit.seed")
_SEED_LOCK = 7_420_261_301

# FK order (parents first); truncation runs in reverse
SEED_ORDER = ("site", "supplier", "material", "contact", "site_responsibility", "inventory_position",
              "inventory_threshold", "inventory_movement", "inventory_alert", "replenishment_request", "notification",
              "activity_event")
RESET_TABLES = SEED_ORDER
SERIAL = {"inventory_movement": "movement_id", "activity_event": "event_id"}


def _copy(conn, table: str, rows: list[dict]) -> None:
    if not rows:
        return
    t = schema.TABLE_BY_NAME[table]
    skip = {SERIAL.get(table)}
    cols = [c.name for c in t.columns if c.name not in skip and c.name in rows[0]]
    jsonb = {c.name for c in t.columns if c.type == "JSONB"}
    col_sql = ", ".join(f'"{c}"' for c in cols)
    with conn.cursor() as cur:
        with cur.copy(f"COPY {table} ({col_sql}) FROM STDIN") as cp:
            for r in rows:
                cp.write_row([Jsonb(r[c]) if c in jsonb and r[c] is not None else r[c] for c in cols])


def _insert_alerts_then_requests(conn, data: dict[str, Any]) -> None:
    """``replenishment_request.alert_id`` references the alert, and the alert's ``request_id`` is a logical link,
    so alerts go in first (request ids included — there is no FK on that side)."""
    _copy(conn, "inventory_alert", data["inventory_alert"])
    _copy(conn, "replenishment_request", data["replenishment_request"])


def apply(conn, data: dict[str, Any]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for table in SEED_ORDER:
        if table in ("inventory_alert", "replenishment_request"):
            continue
        if table == "notification":
            _insert_alerts_then_requests(conn, data)
            counts["inventory_alert"] = len(data["inventory_alert"])
            counts["replenishment_request"] = len(data["replenishment_request"])
        rows = data[table]
        if table == "inventory_movement":
            rows = sorted(rows, key=lambda m: m["movement_id"])
        _copy(conn, table, rows)
        counts[table] = len(rows)
    seq = data["_sequences"]
    for name, key in (("alert_no_seq", "alert"), ("request_no_seq", "request"), ("notification_no_seq", "notification"),
                      ("po_no_seq", "po")):
        conn.execute(f"SELECT setval('{name}', %s, false)", (int(seq[key]),))
    for s in data["app_setting"]:
        conn.execute("INSERT INTO app_setting (key, value, updated_by) VALUES (%s, %s, %s) "
                     "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, "
                     "updated_at = now()", (s["key"], Jsonb(s["value"]), s.get("updated_by") or "seed"))
    return counts


def seed_if_empty() -> dict:
    """Seed once (idempotent). Returns {"seeded": bool, ...}; raises StoreUnavailable when the store is down."""
    with lakebase.connection() as conn:
        conn.execute("SELECT pg_advisory_lock(%s)", (_SEED_LOCK,))
        try:
            n = conn.execute("SELECT count(*) FROM site").fetchone()[0]
            if n:
                return {"seeded": False, "sites": int(n)}
            data = generator.generate()
            with conn.transaction():
                counts = apply(conn, data)
            log.info("seeded app schema: %s", counts)
            return {"seeded": True, "counts": counts}
        finally:
            conn.execute("SELECT pg_advisory_unlock(%s)", (_SEED_LOCK,))


def reset(conn, actor: str) -> dict[str, int]:
    """Truncate the operational tables and seed again (caller holds the transaction)."""
    conn.execute("TRUNCATE " + ", ".join(reversed(RESET_TABLES)) + " RESTART IDENTITY")
    data = generator.generate(dt.datetime.now(dt.timezone.utc))
    counts = apply(conn, data)
    conn.execute("INSERT INTO activity_event (kind, title, detail, actor, severity, entity) VALUES "
                 "('demo.reset', 'Demo data reset', %s, %s, 'info', 'app')",
                 (f"{counts['inventory_position']} positions and {counts['inventory_movement']} movements re-seeded", actor))
    return counts
