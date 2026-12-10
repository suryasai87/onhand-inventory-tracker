"""Threshold assessment — pure functions, no I/O (unit-tested against golden cases).

A position is compared on **usable** stock = on hand − allocated (quarantined stock is not in on hand):

| status     | rule                              | what happens                                              |
|------------|-----------------------------------|-----------------------------------------------------------|
| STOCKOUT   | usable ≤ 0                        | alert (STOCKOUT) → owner + escalation emailed             |
| CRITICAL   | usable ≤ safety stock             | alert (CRITICAL) → owner + escalation emailed             |
| LOW        | usable ≤ reorder point            | alert (LOW) → owner emailed                               |
| OK         | reorder point < usable ≤ max      | an open alert resolves                                    |
| OVERSTOCK  | usable > max level                | an open alert resolves                                    |

Reorder decision uses the inventory *position* (usable + on order): when it is at or below the reorder point the
recommended quantity orders up to the max level, at least the MOQ, rounded up to the order multiple.
"""
from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass

SEVERITY_RANK = {"OK": 0, "OVERSTOCK": 0, "LOW": 1, "CRITICAL": 2, "STOCKOUT": 3}
BREACHES = ("LOW", "CRITICAL", "STOCKOUT")


@dataclass(frozen=True)
class Assessment:
    status: str
    usable: float
    inventory_position: float
    days_of_cover: float | None
    projected_stockout_date: dt.date | None
    stockout_before_receipt: bool
    needs_reorder: bool
    recommended_qty: float
    pct_of_reorder_point: float | None

    @property
    def breached(self) -> bool:
        return self.status in BREACHES

    @property
    def rank(self) -> int:
        return SEVERITY_RANK[self.status]


def round_up(qty: float, multiple: float) -> float:
    if qty <= 0:
        return 0.0
    if multiple <= 0:
        return float(math.ceil(qty))
    return float(math.ceil(qty / multiple - 1e-9) * multiple)


def classify(usable: float, safety_stock: float, reorder_point: float, max_level: float) -> str:
    if usable <= 0:
        return "STOCKOUT"
    if usable <= safety_stock:
        return "CRITICAL"
    if usable <= reorder_point:
        return "LOW"
    if usable > max_level:
        return "OVERSTOCK"
    return "OK"


def recommended_qty(inventory_position: float, reorder_point: float, max_level: float,
                    min_order_qty: float, order_multiple: float) -> float:
    """Order-up-to-max quantity when the inventory position is at or below the reorder point, else 0."""
    if inventory_position > reorder_point:
        return 0.0
    need = max(max_level - inventory_position, min_order_qty)
    return round_up(need, order_multiple)


def assess(*, on_hand: float, allocated: float, on_order: float, safety_stock: float, reorder_point: float,
           max_level: float, min_order_qty: float, order_multiple: float, lead_time_days: int, adu: float,
           today: dt.date, expected_receipt: dt.date | None = None) -> Assessment:
    usable = max(0.0, float(on_hand) - float(allocated))
    status = classify(usable, safety_stock, reorder_point, max_level)
    position = usable + max(0.0, float(on_order))
    cover = (usable / adu) if adu and adu > 0 else None
    stockout_date = today + dt.timedelta(days=int(math.floor(cover))) if cover is not None else None
    if cover is None:
        before_receipt = False
    elif expected_receipt is not None and on_order > 0:
        before_receipt = stockout_date is not None and stockout_date < expected_receipt
    else:
        before_receipt = cover < lead_time_days
    rec = recommended_qty(position, reorder_point, max_level, min_order_qty, order_multiple)
    pct = (usable / reorder_point * 100.0) if reorder_point > 0 else None
    return Assessment(status=status, usable=round(usable, 3), inventory_position=round(position, 3),
                      days_of_cover=None if cover is None else round(cover, 1),
                      projected_stockout_date=stockout_date, stockout_before_receipt=before_receipt,
                      needs_reorder=rec > 0, recommended_qty=rec,
                      pct_of_reorder_point=None if pct is None else round(pct, 1))


def need_by_date(today: dt.date, days_of_cover: float | None, lead_time_days: int) -> dt.date:
    """Need-by = when usable stock would reach zero (at least tomorrow), never later than lead time + 7 days."""
    if days_of_cover is None:
        return today + dt.timedelta(days=lead_time_days)
    days = max(1, min(int(math.floor(days_of_cover)), lead_time_days + 7))
    return today + dt.timedelta(days=days)


def validate_thresholds(safety_stock: float, reorder_point: float, max_level: float, min_order_qty: float,
                        order_multiple: float, lead_time_days: int) -> list[str]:
    """Problems with a threshold set (empty list = valid). Mirrors the table's CHECK constraint."""
    problems: list[str] = []
    for name, value in (("safety_stock", safety_stock), ("reorder_point", reorder_point), ("max_level", max_level),
                        ("min_order_qty", min_order_qty), ("order_multiple", order_multiple)):
        if value is None or (isinstance(value, float) and math.isnan(value)):
            problems.append(f"{name} is required")
    if problems:
        return problems
    if safety_stock < 0:
        problems.append("safety stock cannot be negative")
    if safety_stock > reorder_point:
        problems.append("safety stock must not exceed the reorder point")
    if reorder_point >= max_level:
        problems.append("the reorder point must be below the max level")
    if min_order_qty <= 0:
        problems.append("minimum order quantity must be positive")
    if order_multiple <= 0:
        problems.append("order multiple must be positive")
    if lead_time_days is None or int(lead_time_days) <= 0 or int(lead_time_days) > 365:
        problems.append("lead time must be between 1 and 365 days")
    return problems


def worse(a: str, b: str) -> bool:
    """True when status ``a`` is a worse breach than ``b``."""
    return SEVERITY_RANK.get(a, 0) > SEVERITY_RANK.get(b, 0)
