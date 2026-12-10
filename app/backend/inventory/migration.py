"""Registers the app schema DDL (generated from ``schema.TABLES``) as the first migration."""
from __future__ import annotations

from backend.core import migrations
from backend.inventory import schema

migrations.register("oit_0001_schema", schema.ddl("{app_schema}"))
