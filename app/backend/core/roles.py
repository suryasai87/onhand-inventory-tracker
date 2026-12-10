"""App admins: bootstrap admins from the environment ∪ active grants in ``<app_schema>.app_admin``.

``OIT_PLATFORM_ADMINS`` is set by the bundle to ``<deployer>,<var.platform_admins>``, so the deployer is always an
admin with zero configuration; every other admin is granted from inside the app (Settings › App admins). Grants are
cached for 10 s and invalidated on every grant/revoke, so a grant works on the grantee's next click. When the store
is down, bootstrap admins still work.
"""
from __future__ import annotations

import logging
import threading
import time

from backend.core.config import get_settings
from backend.core.errors import Forbidden

log = logging.getLogger("oit.roles")
TTL_S = 10.0
_lock = threading.Lock()
_cache: dict = {"at": 0.0, "grants": {}, "ok": False}


def bootstrap_admins() -> tuple[str, ...]:
    return get_settings().platform_admins


def _load() -> dict[str, dict]:
    from backend.core import lakebase

    with lakebase.connection(timeout=5.0) as conn:
        rows = lakebase.fetch_all(conn, "SELECT email, granted_by, granted_at, reason FROM app_admin "
                                        "WHERE revoked_at IS NULL")
    return {str(r["email"]).lower(): r for r in rows}


def grants() -> dict[str, dict]:
    from backend.core import lakebase

    if not lakebase.configured():
        return {}
    with _lock:
        if time.time() - _cache["at"] < TTL_S:
            return dict(_cache["grants"])
    try:
        loaded, ok = _load(), True
    except Exception as exc:  # noqa: BLE001 — store down: bootstrap admins still work
        loaded, ok = {}, False
        log.info("admin store unavailable: %s", getattr(exc, "detail", exc))
    with _lock:
        _cache.update(at=time.time(), grants=loaded, ok=ok)
    return dict(loaded)


def invalidate() -> None:
    with _lock:
        _cache.update(at=0.0)


def is_admin(email: str | None) -> bool:
    e = (email or "").strip().lower()
    return bool(e) and (e in bootstrap_admins() or e in grants())


def admin_source(email: str | None) -> str | None:
    e = (email or "").strip().lower()
    if not e:
        return None
    if e == get_settings().deployer:
        return "deployer"
    if e in bootstrap_admins():
        return "bootstrap"
    if e in grants():
        return "granted"
    return None


def require_admin(actor) -> None:
    if not is_admin(getattr(actor, "email", actor)):
        raise Forbidden("this action requires an app admin (Settings › App admins)", code="forbidden")
