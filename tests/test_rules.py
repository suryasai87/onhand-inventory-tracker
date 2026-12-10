import datetime as dt

import pytest

from backend.inventory import rules

TODAY = dt.date(2026, 12, 9)


@pytest.mark.parametrize("usable,expected", [
    (0, "STOCKOUT"), (-5, "STOCKOUT"), (1, "CRITICAL"), (100, "CRITICAL"), (100.01, "LOW"), (400, "LOW"),
    (400.01, "OK"), (1000, "OK"), (1000.5, "OVERSTOCK")])
def test_classify_boundaries(usable, expected):
    # safety stock 100, reorder point 400, max 1000: "at" a threshold is the worse status
    assert rules.classify(usable, 100, 400, 1000) == expected


def test_round_up_to_multiple():
    assert rules.round_up(1, 25) == 25
    assert rules.round_up(25, 25) == 25
    assert rules.round_up(25.000000000001, 25) == 25     # float noise does not add a pallet
    assert rules.round_up(26, 25) == 50
    assert rules.round_up(0, 25) == 0
    assert rules.round_up(3.2, 0) == 4


def test_recommended_qty_orders_up_to_max_with_moq_and_multiple():
    assert rules.recommended_qty(401, 400, 1000, 50, 25) == 0          # above ROP: nothing
    assert rules.recommended_qty(400, 400, 1000, 50, 25) == 600
    assert rules.recommended_qty(390, 400, 1000, 50, 25) == 625        # 610 → next multiple of 25
    assert rules.recommended_qty(990, 400, 1000, 50, 25) == 0
    assert rules.recommended_qty(380, 400, 400.5, 50, 25) == 50        # MOQ wins


def test_assess_uses_usable_and_on_order():
    a = rules.assess(on_hand=500, allocated=150, on_order=0, safety_stock=100, reorder_point=400, max_level=1000,
                     min_order_qty=50, order_multiple=25, lead_time_days=10, adu=50, today=TODAY)
    assert a.usable == 350 and a.status == "LOW" and a.needs_reorder
    assert a.recommended_qty == 650
    assert a.days_of_cover == 7.0 and a.projected_stockout_date == TODAY + dt.timedelta(days=7)
    assert a.stockout_before_receipt                                  # 7 days of cover < 10-day lead time
    covered = rules.assess(on_hand=500, allocated=150, on_order=700, safety_stock=100, reorder_point=400,
                           max_level=1000, min_order_qty=50, order_multiple=25, lead_time_days=10, adu=50, today=TODAY,
                           expected_receipt=TODAY + dt.timedelta(days=3))
    assert covered.status == "LOW" and not covered.needs_reorder and covered.recommended_qty == 0
    assert not covered.stockout_before_receipt                         # the PO lands before the stockout


def test_assess_without_usage_has_no_cover():
    a = rules.assess(on_hand=10, allocated=0, on_order=0, safety_stock=5, reorder_point=8, max_level=20,
                     min_order_qty=1, order_multiple=1, lead_time_days=5, adu=0, today=TODAY)
    assert a.days_of_cover is None and a.projected_stockout_date is None and not a.stockout_before_receipt


def test_need_by_date_bounds():
    assert rules.need_by_date(TODAY, 0.2, 10) == TODAY + dt.timedelta(days=1)
    assert rules.need_by_date(TODAY, 5.9, 10) == TODAY + dt.timedelta(days=5)
    assert rules.need_by_date(TODAY, 90, 10) == TODAY + dt.timedelta(days=17)
    assert rules.need_by_date(TODAY, None, 10) == TODAY + dt.timedelta(days=10)


@pytest.mark.parametrize("vals,ok", [
    ((100, 400, 1000, 50, 25, 10), True),
    ((400, 400, 1000, 50, 25, 10), True),
    ((401, 400, 1000, 50, 25, 10), False),
    ((100, 1000, 1000, 50, 25, 10), False),
    ((-1, 400, 1000, 50, 25, 10), False),
    ((100, 400, 1000, 0, 25, 10), False),
    ((100, 400, 1000, 50, 0, 10), False),
    ((100, 400, 1000, 50, 25, 0), False),
    ((100, 400, 1000, 50, 25, 400), False)])
def test_validate_thresholds(vals, ok):
    assert (rules.validate_thresholds(*vals) == []) is ok


def test_worse():
    assert rules.worse("CRITICAL", "LOW") and rules.worse("STOCKOUT", "CRITICAL")
    assert not rules.worse("LOW", "CRITICAL") and not rules.worse("OK", "LOW")
