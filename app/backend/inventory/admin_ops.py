"""Admin writes: responsibility routing, contacts, email-delivery settings, demo reset (all audited)."""
from __future__ import annotations

from psycopg.types.json import Jsonb

from backend.core import roles
from backend.core.config import get_settings
from backend.core.errors import Conflict, NotFound, ValidationFailed
from backend.core.identity import Actor, is_email, normalise_email
from backend.inventory import seed, service
from backend.inventory.schema import RESPONSIBILITIES
from backend.notify import delivery


def set_assignment(actor: Actor, body: dict) -> None:
    resp = body.get("responsibility")
    if resp not in RESPONSIBILITIES:
        raise ValidationFailed(f"responsibility must be one of {', '.join(RESPONSIBILITIES)}")
    reason = service.require_reason(body.get("reason"))
    category = body.get("category") or "*"
    with service.write_tx(actor) as ctx:
        roles.require_admin(actor)
        if not service.one(ctx.conn, "SELECT 1 AS x FROM site WHERE site_id = %s", (body.get("site_id"),)):
            raise NotFound(f"site {body.get('site_id')} not found")
        contact = service.one(ctx.conn, "SELECT * FROM contact WHERE contact_id = %s", (body.get("contact_id"),))
        if contact is None:
            raise NotFound(f"contact {body.get('contact_id')} not found")
        if category != "*" and not service.one(ctx.conn, "SELECT 1 AS x FROM material WHERE category = %s LIMIT 1",
                                               (category,)):
            raise ValidationFailed(f"unknown material category {category!r}")
        before = service.one(ctx.conn, "SELECT * FROM site_responsibility WHERE site_id = %s AND category = %s AND "
                                       "responsibility = %s FOR UPDATE", (body["site_id"], category, resp))
        ctx.conn.execute("""
            INSERT INTO site_responsibility (site_id, category, responsibility, contact_id, updated_by)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (site_id, category, responsibility) DO UPDATE SET contact_id = EXCLUDED.contact_id,
                updated_by = EXCLUDED.updated_by, updated_at = now()""",
                         (body["site_id"], category, resp, contact["contact_id"], ctx.actor))
        service.audit(ctx, "routing.update", "site_responsibility", f"{body['site_id']}/{category}/{resp}", reason,
                      before, {"contact_id": contact["contact_id"], "email": contact["email"]})
        service.add_event(ctx, "routing.updated", f"{resp.replace('_', ' ').title()} for {body['site_id']}"
                          + ("" if category == "*" else f" · {category}") + f" → {contact['full_name']}", reason, "info",
                          "site_responsibility", f"{body['site_id']}/{category}/{resp}", body["site_id"])


def _validate_contact(body: dict) -> dict:
    email = normalise_email(body.get("email"))
    if not is_email(email):
        raise ValidationFailed("enter a valid email address")
    name = (body.get("full_name") or "").strip()
    title = (body.get("title") or "").strip()
    if len(name) < 2:
        raise ValidationFailed("full_name is required")
    if not title:
        raise ValidationFailed("title is required")
    return {"full_name": name[:120], "email": email, "title": title[:120], "phone": (body.get("phone") or None),
            "active": bool(body.get("active", True))}


def create_contact(actor: Actor, body: dict) -> str:
    vals = _validate_contact(body)
    with service.write_tx(actor) as ctx:
        roles.require_admin(actor)
        if service.one(ctx.conn, "SELECT 1 AS x FROM contact WHERE email = %s", (vals["email"],)):
            raise Conflict(f"a contact with {vals['email']} already exists", code="duplicate")
        n = service.one(ctx.conn, "SELECT coalesce(max(substring(contact_id from 3)::int), 0) + 1 AS n FROM contact "
                                  "WHERE contact_id ~ '^C-[0-9]+$'")["n"]
        cid = f"C-{int(n):02d}"
        ctx.conn.execute("INSERT INTO contact (contact_id, full_name, email, title, phone, active, updated_by) "
                         "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                         (cid, vals["full_name"], vals["email"], vals["title"], vals["phone"], vals["active"], ctx.actor))
        service.audit(ctx, "contact.create", "contact", cid, "new contact", None, vals)
        service.add_event(ctx, "contact.created", f"Contact {vals['full_name']} added", vals["email"], "info", "contact", cid)
    return cid


def update_contact(actor: Actor, contact_id: str, body: dict) -> str:
    vals = _validate_contact(body)
    with service.write_tx(actor) as ctx:
        roles.require_admin(actor)
        before = service.one(ctx.conn, "SELECT * FROM contact WHERE contact_id = %s FOR UPDATE", (contact_id,))
        if before is None:
            raise NotFound(f"contact {contact_id} not found")
        clash = service.one(ctx.conn, "SELECT contact_id FROM contact WHERE email = %s AND contact_id <> %s",
                            (vals["email"], contact_id))
        if clash:
            raise Conflict(f"{vals['email']} already belongs to {clash['contact_id']}", code="duplicate")
        ctx.conn.execute("UPDATE contact SET full_name = %s, email = %s, title = %s, phone = %s, active = %s, "
                         "updated_by = %s, updated_at = now() WHERE contact_id = %s",
                         (vals["full_name"], vals["email"], vals["title"], vals["phone"], vals["active"], ctx.actor,
                          contact_id))
        service.audit(ctx, "contact.update", "contact", contact_id, "contact edited", before, vals)
        service.add_event(ctx, "contact.updated", f"Contact {vals['full_name']} updated", vals["email"], "info",
                          "contact", contact_id)
    return contact_id


def update_delivery(actor: Actor, body: dict) -> None:
    mode = body.get("mode")
    if mode not in delivery.MODES:
        raise ValidationFailed(f"mode must be one of {', '.join(delivery.MODES)}")
    redirect = normalise_email(body.get("redirect_to")) or None
    if mode == "redirect" and not (redirect and is_email(redirect)):
        raise ValidationFailed("redirect mode needs a valid redirect_to email")
    try:
        rate = int(body.get("rate_limit_per_hour"))
        coalesce = int(body.get("coalesce_seconds"))
        interval = int(body.get("simulator_interval_s"))
    except (TypeError, ValueError) as exc:
        raise ValidationFailed("rate_limit_per_hour, coalesce_seconds and simulator_interval_s must be integers") from exc
    if not 1 <= rate <= 500:
        raise ValidationFailed("rate_limit_per_hour must be between 1 and 500")
    if not 0 <= coalesce <= 300:
        raise ValidationFailed("coalesce_seconds must be between 0 and 300")
    if not 15 <= interval <= 3600:
        raise ValidationFailed("simulator_interval_s must be between 15 and 3600")
    reason = service.require_reason(body.get("reason"))
    value = {"mode": mode, "redirect_to": redirect, "rate_limit_per_hour": rate, "coalesce_seconds": coalesce,
             "simulator_enabled": bool(body.get("simulator_enabled")), "simulator_interval_s": interval}
    with service.write_tx(actor) as ctx:
        roles.require_admin(actor)
        before = service.one(ctx.conn, "SELECT value FROM app_setting WHERE key = 'delivery' FOR UPDATE")
        ctx.conn.execute("INSERT INTO app_setting (key, value, updated_by) VALUES ('delivery', %s, %s) "
                         "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, "
                         "updated_at = now()", (Jsonb(value), ctx.actor))
        service.audit(ctx, "settings.delivery", "app_setting", "delivery", reason,
                      before["value"] if before else None, value)
        service.add_event(ctx, "settings.updated", f"Email delivery: {mode}"
                          + (f" → {redirect}" if mode == "redirect" else ""), reason, "info", "app_setting", "delivery")


def reset_demo(actor: Actor, reason: str | None) -> dict:
    text = service.require_reason(reason)
    with service.write_tx(actor) as ctx:
        roles.require_admin(actor)
        counts = seed.reset(ctx.conn, ctx.actor)
        service.audit(ctx, "demo.reset", "app", get_settings().app_name, text, None, counts)
    return counts
