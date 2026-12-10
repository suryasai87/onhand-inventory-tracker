"""A read snapshot of the Lakebase tables, from whichever tier answered.

Every tier yields the same normalised rows (types from ``schema.TABLES``): TIMESTAMPTZ → aware UTC datetime,
DATE → date, DOUBLE → float, INTEGER → int, BOOLEAN → bool, JSONB → dict/list. Views compute everything else
in Python (``views.py``), so the three tiers can never disagree on a rule.

Tiers (first that answers wins; ``OIT_FORCE_TIER`` pins one):

1. ``lakebase``  — the app's Postgres schema over the pooled connection.
2. ``warehouse`` — the same tables through the Unity Catalog catalog the Lakebase database is registered as
   (``OIT_UC_CATALOG``), on the SQL warehouse. Independent of the app's Postgres pool / OAuth role.
3. ``synthetic`` — ``generator.generate()`` in memory, labelled amber in the UI. Writes are refused (503).
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from backend.core import lakebase, warehouse
from backend.core.breakers import BREAKERS
from backend.core.config import get_settings
from backend.core.jsonutil import parse_date, parse_ts
from backend.inventory import generator, schema

log = logging.getLogger("oit.snapshot")

HISTORY_WINDOW_DAYS = 61
RECENT_LIMIT = 400
CACHE_TTL_S = 2.0

# columns never pulled into a snapshot (large; fetched on demand)
HEAVY = {"notification": {"body_html"}}


@dataclass
class Snapshot:
    source: str
    as_of: dt.datetime
    tables: dict[str, list[dict]]
    degraded_reason: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    def rows(self, name: str) -> list[dict]:
        return self.tables.get(name, [])

    def envelope(self) -> dict:
        return {"source": self.source, "as_of": self.as_of.replace(microsecond=0).isoformat().replace("+00:00", "Z"),
                "degraded_reason": self.degraded_reason}


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _aware(value: Any) -> dt.datetime | None:
    ts = parse_ts(value)
    return ts.replace(tzinfo=dt.timezone.utc) if ts is not None else None


def normalise(table: str, rows: list[dict]) -> list[dict]:
    t = schema.TABLE_BY_NAME[table]
    types = {c.name: c.type for c in t.columns}
    out = []
    for row in rows:
        r: dict[str, Any] = {}
        for k, v in row.items():
            typ = types.get(k)
            if v is None or typ is None:
                r[k] = v
            elif typ == "TIMESTAMPTZ":
                r[k] = _aware(v)
            elif typ == "DATE":
                r[k] = parse_date(v)
            elif typ == "DOUBLE PRECISION":
                r[k] = float(v)
            elif typ in ("INTEGER", "BIGSERIAL"):
                r[k] = int(float(v))
            elif typ == "BOOLEAN":
                r[k] = v if isinstance(v, bool) else str(v).lower() in ("true", "t", "1")
            elif typ == "JSONB":
                r[k] = json.loads(v) if isinstance(v, str) else v
            else:
                r[k] = v if isinstance(v, str) else str(v)
        out.append(r)
    return out


def _columns(table: str) -> list[str]:
    heavy = HEAVY.get(table, set())
    return [c.name for c in schema.TABLE_BY_NAME[table].columns if c.name not in heavy]


def _queries(cutoff: dt.datetime) -> dict[str, tuple[str, dict]]:
    """One SELECT per table, written in the SQL both Postgres and Databricks SQL accept (``{t}`` = table ref,
    ``:cutoff`` = bound parameter)."""
    def cols(t: str) -> str:
        return ", ".join(_columns(t))

    q: dict[str, tuple[str, dict]] = {}
    for t in ("site", "supplier", "material", "contact", "site_responsibility", "inventory_position",
              "inventory_threshold", "app_setting"):
        q[t] = (f"SELECT {cols(t)} FROM {{t}}", {})
    q["inventory_movement"] = (f"SELECT {cols('inventory_movement')} FROM {{t}} WHERE created_at >= :cutoff "
                               "ORDER BY created_at, movement_id", {"cutoff": cutoff})
    q["inventory_alert"] = (f"SELECT {cols('inventory_alert')} FROM {{t}} WHERE status <> 'RESOLVED' "
                            f"OR opened_at >= :cutoff", {"cutoff": cutoff})
    q["replenishment_request"] = (f"SELECT {cols('replenishment_request')} FROM {{t}} WHERE status IN "
                                  "('DRAFT', 'SUBMITTED', 'ORDERED') OR created_at >= :cutoff", {"cutoff": cutoff})
    q["notification"] = (f"SELECT {cols('notification')} FROM {{t}} ORDER BY created_at DESC LIMIT {RECENT_LIMIT}", {})
    q["activity_event"] = (f"SELECT {cols('activity_event')} FROM {{t}} ORDER BY occurred_at DESC LIMIT 80", {})
    return q


def _from_lakebase(cutoff: dt.datetime) -> dict[str, list[dict]]:
    from psycopg import sql as pgsql

    s = get_settings().app_schema
    out: dict[str, list[dict]] = {}
    with lakebase.connection() as conn:
        with conn.transaction():   # one consistent read
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            for table, (text, params) in _queries(cutoff).items():
                ref = pgsql.SQL("{}.{}").format(pgsql.Identifier(s), pgsql.Identifier(table)).as_string(conn)
                pg_text = text.replace("{t}", ref).replace(":cutoff", "%(cutoff)s")
                out[table] = lakebase.fetch_all(conn, pg_text, params or None)
    return out


def _from_warehouse(cutoff: dt.datetime) -> dict[str, list[dict]]:
    s = get_settings()
    out: dict[str, list[dict]] = {}
    for table, (text, params) in _queries(cutoff).items():
        out[table] = warehouse.query(text.replace("{t}", s.uc_view(table)), params, timeout_s=50)
    return out


_synthetic: dict[str, Any] = {"data": None}
_synth_lock = threading.Lock()


def synthetic_tables() -> dict[str, list[dict]]:
    with _synth_lock:
        if _synthetic["data"] is None:
            anchor = utcnow().replace(minute=0, second=0, microsecond=0)
            _synthetic["data"] = generator.generate(anchor)
        data = _synthetic["data"]
    return {k: v for k, v in data.items() if not k.startswith("_")}


_cache: dict[str, Any] = {"snap": None, "at": 0.0}
_cache_lock = threading.Lock()


def invalidate() -> None:
    with _cache_lock:
        _cache.update(snap=None, at=0.0)


def load(*, use_cache: bool = True) -> Snapshot:
    """The current snapshot from the first tier that answers. Never raises."""
    if use_cache:
        with _cache_lock:
            snap = _cache["snap"]
            if snap is not None and time.time() - _cache["at"] < CACHE_TTL_S:
                return snap
    snap = _load_uncached()
    with _cache_lock:
        _cache.update(snap=snap, at=time.time())
    return snap


def _load_uncached() -> Snapshot:
    s = get_settings()
    now = utcnow()
    cutoff = now - dt.timedelta(days=HISTORY_WINDOW_DAYS)
    reasons: list[str] = []
    forced = s.force_tier
    if forced in (None, "lakebase") and s.lakebase_project:
        try:
            raw = _from_lakebase(cutoff)
            if raw.get("site"):
                return Snapshot("lakebase", now, {k: normalise(k, v) for k, v in raw.items()})
            reasons.append("Lakebase answered but the app schema is not seeded yet")
        except Exception as exc:  # noqa: BLE001 — degrade, never fail a read
            reasons.append(f"Lakebase: {getattr(exc, 'detail', None) or f'{type(exc).__name__}: {str(exc)[:160]}'}")
    if forced in (None, "warehouse") and s.warehouse_id and not BREAKERS["warehouse"].is_open():
        try:
            raw = _from_warehouse(cutoff)
            BREAKERS["warehouse"].ok()
            if raw.get("site"):
                return Snapshot("warehouse", now, {k: normalise(k, v) for k, v in raw.items()},
                                degraded_reason="; ".join(reasons) or None)
            reasons.append("Warehouse tier answered with no rows")
        except Exception as exc:  # noqa: BLE001
            if getattr(exc, "transient", True):
                BREAKERS["warehouse"].fail(str(exc)[:200])
            reasons.append(f"Warehouse: {str(exc)[:160]}")
    tables = {k: normalise(k, v) if k in schema.TABLE_BY_NAME else v for k, v in synthetic_tables().items()}
    reason = "; ".join(reasons) or ("pinned by OIT_FORCE_TIER" if forced == "synthetic" else "no store configured")
    return Snapshot("synthetic", now, tables, degraded_reason=reason)
