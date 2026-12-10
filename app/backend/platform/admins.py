"""In-app admin delegation and the workspace-user picker.

* Effective admins = bootstrap (``OIT_PLATFORM_ADMINS``: deployer first) ∪ active ``app_admin`` grants.
* Grant / revoke need an admin, a reason, and are audited. The deployer and bootstrap admins cannot be revoked in the
  app; the last admin cannot be removed. Any email may be granted (a warning when it is not a workspace user yet).
* The picker searches SCIM as the app service principal; failures answer ``source: none`` with a reason.
"""
from __future__ import annotations

import logging

from backend.core import lakebase, roles
from backend.core.config import get_settings
from backend.core.errors import Conflict, ValidationFailed
from backend.core.identity import Actor, is_email, normalise_email
from backend.core.jsonutil import clean
from backend.inventory import service

log = logging.getLogger("oit.admins")


def admin_rows() -> list[dict]:
    s = get_settings()
    rows: list[dict] = []
    for e in s.platform_admins:
        rows.append({"email": e, "source": "deployer" if e == s.deployer else "bootstrap", "granted_by": None,
                     "granted_at": None, "reason": None, "removable": False})
    boot = set(s.platform_admins)
    granted = roles.grants()
    removable_count = len(boot) + len(granted)
    for e, g in sorted(granted.items()):
        if e in boot:
            continue
        rows.append({"email": e, "source": "granted", "granted_by": g.get("granted_by"),
                     "granted_at": clean(g.get("granted_at")), "reason": g.get("reason"),
                     "removable": removable_count > 1})
    return rows


def grant(actor: Actor, email: str, reason: str | None) -> None:
    e = normalise_email(email)
    if not is_email(e):
        raise ValidationFailed("enter a valid email address")
    text = service.require_reason(reason)
    with service.write_tx(actor) as ctx:
        roles.require_admin(actor)
        if e in get_settings().platform_admins:
            raise Conflict(f"{e} is already a bootstrap admin", code="already_admin")
        existing = service.one(ctx.conn, "SELECT * FROM app_admin WHERE email = %s FOR UPDATE", (e,))
        if existing and existing.get("revoked_at") is None:
            raise Conflict(f"{e} is already an admin", code="already_admin")
        ctx.conn.execute("INSERT INTO app_admin (email, granted_by, reason) VALUES (%s, %s, %s) ON CONFLICT (email) DO "
                         "UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = now(), reason = EXCLUDED.reason, "
                         "revoked_by = NULL, revoked_at = NULL, revoke_reason = NULL", (e, ctx.actor, text))
        service.audit(ctx, "admin.grant", "app_admin", e, text, None, {"email": e})
        service.add_event(ctx, "admin.granted", f"{e} is now an app admin", text, "info", "app_admin", e)
    roles.invalidate()


def revoke(actor: Actor, email: str, reason: str | None) -> None:
    e = normalise_email(email)
    text = service.require_reason(reason)
    with service.write_tx(actor) as ctx:
        roles.require_admin(actor)
        if e in get_settings().platform_admins:
            raise Conflict(f"{e} is a {'deployer' if e == get_settings().deployer else 'bootstrap'} admin and cannot "
                           "be removed in the app", code="not_removable")
        row = service.one(ctx.conn, "SELECT * FROM app_admin WHERE email = %s AND revoked_at IS NULL FOR UPDATE", (e,))
        if row is None:
            raise Conflict(f"{e} is not a granted admin", code="not_admin")
        active = service.one(ctx.conn, "SELECT count(*) AS n FROM app_admin WHERE revoked_at IS NULL")["n"]
        if int(active) + len(get_settings().platform_admins) <= 1:
            raise Conflict("the last admin cannot be removed", code="last_admin")
        ctx.conn.execute("UPDATE app_admin SET revoked_by = %s, revoked_at = now(), revoke_reason = %s WHERE email = %s",
                         (ctx.actor, text, e))
        service.audit(ctx, "admin.revoke", "app_admin", e, text, {"email": e}, None)
        service.add_event(ctx, "admin.revoked", f"{e} is no longer an app admin", text, "info", "app_admin", e)
    roles.invalidate()


def search_users(q: str) -> dict:
    from backend.core.config import workspace_client

    term = (q or "").replace('"', "").replace("\\", "").strip()
    if len(term) < 2:
        return {"users": [], "source": "none", "reason": "type at least 2 characters"}
    try:
        res = workspace_client().api_client.do(
            "GET", "/api/2.0/preview/scim/v2/Users",
            query={"filter": f'userName co "{term}" or displayName co "{term}"', "attributes": "userName,displayName",
                   "count": 20})
        users = [{"email": str(u.get("userName", "")).lower(), "display_name": u.get("displayName")}
                 for u in (res or {}).get("Resources", []) if u.get("userName")]
        return {"users": users, "source": "scim", "reason": None}
    except Exception as exc:  # noqa: BLE001
        return {"users": [], "source": "none", "reason": f"directory lookup unavailable: {str(exc)[:160]}"}


def ping_store() -> bool:
    try:
        lakebase.ping()
        return True
    except Exception:  # noqa: BLE001
        return False
