"""Shared test setup: the backend on sys.path, a synthetic-tier environment by default (no network)."""
from __future__ import annotations

import datetime as dt
import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))

OFFLINE_ENV = {"OIT_FORCE_TIER": "synthetic", "OIT_BACKGROUND": "false", "OIT_LOCAL_USER": "planner@example.org",
               "OIT_PLATFORM_ADMINS": "admin@example.org", "OIT_DISPATCH_ENABLED": "false", "OIT_WAREHOUSE_ID": "none"}
ANCHOR = dt.datetime(2026, 12, 9, 6, 0, tzinfo=dt.timezone.utc)


def pytest_configure(config):
    config.addinivalue_line("markers", "live: needs Lakebase (scratch schema) — run with -m live")


@pytest.fixture(autouse=True)
def _offline_env(monkeypatch, request):
    if request.node.get_closest_marker("live"):
        yield
        return
    for k, v in OFFLINE_ENV.items():
        monkeypatch.setenv(k, v)
    from backend.core.config import reset_settings
    from backend.inventory import snapshot

    reset_settings()
    snapshot.invalidate()
    yield
    reset_settings()
    snapshot.invalidate()


@pytest.fixture(scope="session")
def dataset():
    from backend.inventory import generator

    return generator.generate(ANCHOR)


@pytest.fixture()
def snap(dataset):
    from backend.inventory import schema
    from backend.inventory.snapshot import Snapshot, normalise

    tables = {k: normalise(k, v) for k, v in dataset.items() if k in schema.TABLE_BY_NAME}
    return Snapshot("synthetic", ANCHOR, tables, degraded_reason="test")
