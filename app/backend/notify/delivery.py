"""Who an email is actually delivered to — pure decision logic (unit-tested).

Databricks SQL alerts email **workspace users** (``user_name`` subscriptions of the job's SQL alert task), so:

* ``redirect`` (default for demos): every real email goes to ``redirect_to`` (e.g. the presenter); the table inside
  still names the responsible person it was meant for.
* ``direct``: to the responsible person when they are a workspace user; reserved example domains and
  non-workspace addresses are recorded as SIMULATED with the reason.
* ``off``: everything stays in the outbox (SIMULATED).

TEST emails always go to the person who asked for them (unless delivery is off or the channel is not ready).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

RESERVED_DOMAINS = ("example.com", "example.org", "example.net", "example.edu", "invalid", "test", "localhost")
DEFAULT_SETTINGS = {"mode": "redirect", "redirect_to": None, "rate_limit_per_hour": 30, "coalesce_seconds": 5,
                    "simulator_enabled": False, "simulator_interval_s": 45}
MODES = ("redirect", "direct", "off")


@dataclass(frozen=True)
class Decision:
    deliver_to: str | None
    reason: str | None

    @property
    def real(self) -> bool:
        return self.deliver_to is not None


def reserved(email: str) -> bool:
    domain = (email or "").rsplit("@", 1)[-1].lower()
    return any(domain == d or domain.endswith("." + d) for d in RESERVED_DOMAINS)


def decide(*, kind: str, intended: str, mode: str, redirect_to: str | None, dispatch_enabled: bool, ready: bool,
           not_ready_reason: str | None, is_workspace_user: Callable[[str], bool | None], sent_last_hour: int,
           rate_limit_per_hour: int) -> Decision:
    if not dispatch_enabled:
        return Decision(None, "Email delivery is disabled for this deployment (OIT_DISPATCH_ENABLED=false)")
    if mode == "off":
        return Decision(None, "Delivery is off (Settings › Email delivery) — kept in the outbox")
    if not ready:
        return Decision(None, f"Databricks SQL alert channel not ready: {not_ready_reason or 'no warehouse configured'}")
    if sent_last_hour >= rate_limit_per_hour:
        return Decision(None, f"Rate limit reached ({rate_limit_per_hour} emails per hour) — kept in the outbox")
    if kind == "TEST":
        if reserved(intended):
            return Decision(None, "Reserved example domain — not a real mailbox")
        return Decision(intended, None)
    if mode == "redirect":
        target = (redirect_to or "").strip().lower()
        if not target:
            return Decision(None, "Redirect mode without a redirect address (Settings › Email delivery)")
        if target == intended.lower():
            return Decision(target, None)
        return Decision(target, f"Redirected (demo routing) — meant for {intended}")
    # direct
    if reserved(intended):
        return Decision(None, "Reserved example domain — not a real mailbox (assign a workspace user in Routing)")
    ws = is_workspace_user(intended)
    if ws is False:
        return Decision(None, "Not a workspace user — Databricks SQL alerts email workspace users only")
    return Decision(intended.lower(), None if ws else "Workspace membership not verified")


def merged_settings(stored: dict | None, deployer: str | None) -> dict:
    out = dict(DEFAULT_SETTINGS)
    out.update({k: v for k, v in (stored or {}).items() if k in DEFAULT_SETTINGS})
    if out["mode"] not in MODES:
        out["mode"] = "redirect"
    if out["mode"] == "redirect" and not out.get("redirect_to") and deployer:
        out["redirect_to"] = deployer
    return out
