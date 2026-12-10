"""The declared data model is self-consistent: DDL renders, relationships resolve, domains cover every table."""
from backend.inventory import schema
from backend.notify import templates as T


def test_ddl_renders_every_table_and_comment():
    text = schema.ddl('"oit"')
    for t in schema.TABLES:
        assert f'CREATE TABLE IF NOT EXISTS "oit".{t.name} (' in text
        assert f'COMMENT ON TABLE "oit".{t.name} IS' in text
    assert "CREATE OR REPLACE VIEW \"oit\".v_email_dispatch" in text
    assert "{s}" not in text and "{app_schema}" not in text


def test_primary_keys_exist():
    for t in schema.TABLES:
        for c in t.primary_key:
            t.col(c)


def test_relationship_ends_exist():
    for ft, fc, tt, tc, _ in schema.RELATIONSHIPS:
        for table, cols in ((ft, fc), (tt, tc)):
            t = schema.TABLE_BY_NAME[table]
            for c in cols.strip("()").split(","):
                t.col(c.strip())


def test_domains_cover_every_table_exactly_once():
    ids = {d["id"] for d in schema.DOMAINS}
    assert all(t.domain in ids for t in schema.TABLES)
    assert {t.domain for t in schema.TABLES} == ids


def test_dispatch_view_and_alert_queries_line_up():
    view_cols = {"notification_id", "channel_group", "kind", "batch_id", "delivered_to", "queued_at", "event", "site",
                 "material", "usable_on_hand", "threshold", "days_of_cover", "replenishment", "link", "responsible"}
    for c in ("row_event", "row_site", "row_material", "row_stock", "row_threshold", "row_cover", "row_request", "row_link"):
        schema.TABLE_BY_NAME["notification"].col(c)
    for g, cols in T.ALERT_COLUMNS.items():
        assert {c for c, _ in cols} <= view_cols
        q = T.alert_query(g, "`cat`.`oit`.`v_email_dispatch`")
        assert "count(*) OVER () AS items" in q and f"channel_group = '{g}'" in q


def test_reserved_words_avoided():
    # "at" broke nothing yet, but keep timestamps unambiguous in both Postgres and Databricks SQL
    for t in schema.TABLES:
        assert "at" not in {c.name for c in t.columns}
