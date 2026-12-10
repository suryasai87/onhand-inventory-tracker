"""The Lakebase data model, declared once.

``TABLES`` drives three things so they can never drift apart:

* the DDL (``ddl()``) the app's migration applies to its own Postgres schema (``OIT_APP_SCHEMA``),
  including ``COMMENT ON`` for every table and column;
* the data-model payload of ``GET /api/data-model`` when the store is unreachable (the live tier reads
  ``information_schema`` instead, and the comments it finds there are these);
* the tests that check every declared relationship points at real tables and columns.

``category = '*'`` in ``site_responsibility`` means "every category at the site" (the API maps it to ``null``).
Foreign keys between Lakebase tables are enforced; the alert ↔ request link is logical (it is circular).
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Col:
    name: str
    type: str
    comment: str
    nullable: bool = True
    default: str | None = None


@dataclass(frozen=True)
class Table:
    name: str
    comment: str
    columns: tuple[Col, ...]
    primary_key: tuple[str, ...]
    domain: str
    constraints: tuple[str, ...] = ()       # extra table constraints (inside CREATE TABLE)
    after: tuple[str, ...] = field(default=())  # indexes etc. (``{s}`` = schema)

    def col(self, name: str) -> Col:
        for c in self.columns:
            if c.name == name:
                return c
        raise KeyError(f"{self.name}.{name}")


STOCK_STATUSES = ("STOCKOUT", "CRITICAL", "LOW", "OK", "OVERSTOCK")
BREACH_SEVERITIES = ("STOCKOUT", "CRITICAL", "LOW")
REPLENISHMENT_MODES = ("AUTO_SUBMIT", "SUGGEST", "NOTIFY_ONLY")
REQUEST_STATUSES = ("DRAFT", "SUBMITTED", "ORDERED", "RECEIVED", "REJECTED", "CANCELLED")
OPEN_REQUEST_STATUSES = ("DRAFT", "SUBMITTED", "ORDERED")
REQUEST_TRIGGERS = ("AUTO_THRESHOLD", "SUGGESTED", "MANUAL")
ALERT_STATUSES = ("OPEN", "ACKNOWLEDGED", "RESOLVED")
NOTIFICATION_STATUSES = ("PENDING", "DISPATCHING", "SENT", "SIMULATED", "FAILED")
NOTIFICATION_KINDS = ("LOW_STOCK", "CRITICAL_STOCK", "STOCKOUT", "ESCALATION", "REPLENISHMENT_SUBMITTED",
                      "REPLENISHMENT_ORDERED", "REPLENISHMENT_REJECTED", "REPLENISHMENT_RECEIVED", "TEST")
STOCK_KINDS = ("LOW_STOCK", "CRITICAL_STOCK", "STOCKOUT", "ESCALATION", "TEST")
CHANNELS = ("DATABRICKS_SQL_ALERT", "OUTBOX", "SEED")
RESPONSIBILITIES = ("ALERT_OWNER", "APPROVER", "ESCALATION")
MOVEMENT_TYPES = ("GOODS_ISSUE", "GOODS_RECEIPT", "ADJUSTMENT", "CYCLE_COUNT")
MOVEMENT_SOURCES = ("MES", "ERP", "WMS", "APP", "SIMULATOR", "SEED")


def _in(col: str, values: tuple[str, ...]) -> str:
    return f"CHECK ({col} IN ({', '.join(repr(v) for v in values)}))"


TS = "TIMESTAMPTZ"
NUM = "DOUBLE PRECISION"

TABLES: tuple[Table, ...] = (
    Table("site", "Manufacturing sites of the network (master data from ERP plant records).", (
        Col("site_id", "TEXT", "Site key, e.g. S-RAL", False),
        Col("site_code", "TEXT", "Three-letter site code", False),
        Col("name", "TEXT", "Site display name", False),
        Col("city", "TEXT", "City", False),
        Col("country", "TEXT", "Country", False),
        Col("site_type", "TEXT", "Manufacturing type (oral solids, sterile fill-finish, API, biologics, devices, packaging)", False),
        Col("timezone", "TEXT", "IANA time zone of the site", False),
    ), ("site_id",), "network", constraints=("CONSTRAINT site_code_uq UNIQUE (site_code)",)),

    Table("supplier", "Approved suppliers and their quoted lead times.", (
        Col("supplier_id", "TEXT", "Supplier key", False),
        Col("name", "TEXT", "Supplier name", False),
        Col("country", "TEXT", "Supplier country", False),
        Col("lead_time_days", "INTEGER", "Quoted lead time in days", False),
        Col("contact_email", "TEXT", "Supplier order desk (synthetic, reserved example.com domain)", False),
    ), ("supplier_id",), "network"),

    Table("material", "Material master: APIs, excipients, packaging components, process consumables and MRO spares.", (
        Col("material_id", "TEXT", "Material key", False),
        Col("sku", "TEXT", "ERP material number", False),
        Col("description", "TEXT", "Material description", False),
        Col("category", "TEXT", "Material category (routing of alerts can differ per category)", False),
        Col("uom", "TEXT", "Base unit of measure", False),
        Col("unit_cost", NUM, "Standard cost per unit (USD)", False),
        Col("criticality", "TEXT", "ABC criticality (A = line-stopping)", False),
        Col("gmp_critical", "BOOLEAN", "GMP-relevant material (quality-released lots only)", False, "false"),
        Col("default_supplier_id", "TEXT", "Default approved supplier"),
    ), ("material_id",), "network", constraints=(
        "CONSTRAINT material_sku_uq UNIQUE (sku)",
        "CONSTRAINT material_criticality_chk CHECK (criticality IN ('A', 'B', 'C'))",
        "CONSTRAINT material_supplier_fk FOREIGN KEY (default_supplier_id) REFERENCES {s}.supplier (supplier_id)",
    )),

    Table("contact", "People who receive inventory emails or approve replenishment (planners, supply chain managers, site directors).", (
        Col("contact_id", "TEXT", "Contact key", False),
        Col("full_name", "TEXT", "Full name", False),
        Col("email", "TEXT", "Email address (lower case); real delivery needs a workspace user", False),
        Col("title", "TEXT", "Job title", False),
        Col("phone", "TEXT", "Phone"),
        Col("active", "BOOLEAN", "Receives email when true", False, "true"),
        Col("updated_by", "TEXT", "Last changed by"),
        Col("updated_at", TS, "Last changed at", False, "now()"),
    ), ("contact_id",), "routing", constraints=(
        "CONSTRAINT contact_email_uq UNIQUE (email)",
        "CONSTRAINT contact_email_chk CHECK (email = lower(email) AND position('@' IN email) > 1)",
    )),

    Table("site_responsibility", "Who is responsible for what at each site: the respective person an email goes to.", (
        Col("site_id", "TEXT", "Site", False),
        Col("category", "TEXT", "Material category, or * for every category at the site", False, "'*'"),
        Col("responsibility", "TEXT", "ALERT_OWNER (gets below-threshold emails), APPROVER (approves replenishment), ESCALATION (critical / stockout copy)", False),
        Col("contact_id", "TEXT", "The responsible contact", False),
        Col("updated_by", "TEXT", "Last changed by"),
        Col("updated_at", TS, "Last changed at", False, "now()"),
    ), ("site_id", "category", "responsibility"), "routing", constraints=(
        "CONSTRAINT site_responsibility_resp_chk " + _in("responsibility", RESPONSIBILITIES),
        "CONSTRAINT site_responsibility_site_fk FOREIGN KEY (site_id) REFERENCES {s}.site (site_id)",
        "CONSTRAINT site_responsibility_contact_fk FOREIGN KEY (contact_id) REFERENCES {s}.contact (contact_id)",
    )),

    Table("inventory_position", "On-hand stock per site and material (the live balance every movement updates).", (
        Col("site_id", "TEXT", "Site", False),
        Col("material_id", "TEXT", "Material", False),
        Col("storage_location", "TEXT", "Warehouse storage location", False),
        Col("on_hand", NUM, "Unrestricted stock on hand", False),
        Col("allocated", NUM, "Reserved for released work orders", False, "0"),
        Col("quarantine", NUM, "Under QC hold (not usable, not in on_hand)", False, "0"),
        Col("last_movement_at", TS, "Time of the last movement"),
        Col("updated_at", TS, "Last changed at", False, "now()"),
    ), ("site_id", "material_id"), "inventory", constraints=(
        "CONSTRAINT inventory_position_qty_chk CHECK (on_hand >= 0 AND allocated >= 0 AND quarantine >= 0)",
        "CONSTRAINT inventory_position_site_fk FOREIGN KEY (site_id) REFERENCES {s}.site (site_id)",
        "CONSTRAINT inventory_position_material_fk FOREIGN KEY (material_id) REFERENCES {s}.material (material_id)",
    )),

    Table("inventory_threshold", "Planner-governed thresholds per position: safety stock, reorder point, max level and the replenishment policy.", (
        Col("site_id", "TEXT", "Site", False),
        Col("material_id", "TEXT", "Material", False),
        Col("safety_stock", NUM, "Below this the position is CRITICAL", False),
        Col("reorder_point", NUM, "At or below this the position is LOW and the owner is emailed", False),
        Col("max_level", NUM, "Order-up-to level; above it the position is OVERSTOCK", False),
        Col("min_order_qty", NUM, "Supplier minimum order quantity", False),
        Col("order_multiple", NUM, "Order in multiples of (pallet / bag size)", False),
        Col("lead_time_days", "INTEGER", "Replenishment lead time used for need-by dates and stockout risk", False),
        Col("replenishment_mode", "TEXT", "AUTO_SUBMIT, SUGGEST (draft for the owner) or NOTIFY_ONLY", False, "'SUGGEST'"),
        Col("version", "INTEGER", "Optimistic-lock version", False, "1"),
        Col("updated_by", "TEXT", "Last changed by"),
        Col("updated_at", TS, "Last changed at", False, "now()"),
    ), ("site_id", "material_id"), "inventory", constraints=(
        "CONSTRAINT inventory_threshold_order_chk CHECK (safety_stock >= 0 AND safety_stock <= reorder_point "
        "AND reorder_point < max_level AND min_order_qty > 0 AND order_multiple > 0 AND lead_time_days > 0)",
        "CONSTRAINT inventory_threshold_mode_chk " + _in("replenishment_mode", REPLENISHMENT_MODES),
        "CONSTRAINT inventory_threshold_position_fk FOREIGN KEY (site_id, material_id) "
        "REFERENCES {s}.inventory_position (site_id, material_id)",
    )),

    Table("inventory_movement", "Append-only stock ledger: goods issues (MES), goods receipts (ERP), adjustments and cycle counts (WMS).", (
        Col("movement_id", "BIGSERIAL", "Movement key", False),
        Col("site_id", "TEXT", "Site", False),
        Col("material_id", "TEXT", "Material", False),
        Col("movement_type", "TEXT", "GOODS_ISSUE, GOODS_RECEIPT, ADJUSTMENT or CYCLE_COUNT", False),
        Col("qty", NUM, "Signed quantity (issues negative)", False),
        Col("on_hand_after", NUM, "On hand after the movement", False),
        Col("reference", "TEXT", "Work order, PO or count document"),
        Col("source", "TEXT", "Originating system: MES, ERP, WMS, APP, SIMULATOR or SEED", False),
        Col("actor", "TEXT", "User or system that posted it", False),
        Col("note", "TEXT", "Free-text note"),
        Col("created_at", TS, "Posting time", False, "now()"),
    ), ("movement_id",), "inventory", constraints=(
        "CONSTRAINT inventory_movement_type_chk " + _in("movement_type", MOVEMENT_TYPES),
        "CONSTRAINT inventory_movement_source_chk " + _in("source", MOVEMENT_SOURCES),
        "CONSTRAINT inventory_movement_position_fk FOREIGN KEY (site_id, material_id) "
        "REFERENCES {s}.inventory_position (site_id, material_id)",
    ), after=(
        "CREATE INDEX IF NOT EXISTS inventory_movement_pos_idx ON {s}.inventory_movement (site_id, material_id, created_at DESC)",
        "CREATE INDEX IF NOT EXISTS inventory_movement_at_idx ON {s}.inventory_movement (created_at DESC)",
    )),

    Table("inventory_alert", "Below-threshold alerts: one open alert per position, escalated when it worsens, resolved when stock recovers.", (
        Col("alert_id", "TEXT", "Alert number, e.g. AL-2051", False, "('AL-' || nextval('{s}.alert_no_seq'))"),
        Col("site_id", "TEXT", "Site", False),
        Col("material_id", "TEXT", "Material", False),
        Col("severity", "TEXT", "LOW, CRITICAL or STOCKOUT (worst seen while open)", False),
        Col("status", "TEXT", "OPEN, ACKNOWLEDGED or RESOLVED", False, "'OPEN'"),
        Col("opened_at", TS, "Opened at", False, "now()"),
        Col("updated_at", TS, "Last changed at", False, "now()"),
        Col("escalated_at", TS, "When the severity last worsened"),
        Col("on_hand_at_open", NUM, "Usable stock when the alert opened", False),
        Col("reorder_point", NUM, "Reorder point at open", False),
        Col("safety_stock", NUM, "Safety stock at open", False),
        Col("days_of_cover", NUM, "Days of cover at open"),
        Col("projected_stockout_date", "DATE", "Projected stockout date at open"),
        Col("recommended_qty", NUM, "Recommended order quantity at open", False, "0"),
        Col("request_id", "TEXT", "Linked replenishment request (logical link)"),
        Col("acknowledged_by", "TEXT", "Acknowledged by"),
        Col("acknowledged_at", TS, "Acknowledged at"),
        Col("ack_note", "TEXT", "Acknowledgement note"),
        Col("resolved_at", TS, "Resolved at"),
        Col("resolution", "TEXT", "How it was resolved"),
    ), ("alert_id",), "alerts", constraints=(
        "CONSTRAINT inventory_alert_severity_chk " + _in("severity", BREACH_SEVERITIES),
        "CONSTRAINT inventory_alert_status_chk " + _in("status", ALERT_STATUSES),
        "CONSTRAINT inventory_alert_position_fk FOREIGN KEY (site_id, material_id) "
        "REFERENCES {s}.inventory_position (site_id, material_id)",
    ), after=(
        "CREATE UNIQUE INDEX IF NOT EXISTS inventory_alert_one_open ON {s}.inventory_alert (site_id, material_id) "
        "WHERE status <> 'RESOLVED'",
        "CREATE INDEX IF NOT EXISTS inventory_alert_opened_idx ON {s}.inventory_alert (opened_at DESC)",
    )),

    Table("replenishment_request", "Replenishment requests: DRAFT → SUBMITTED → ORDERED (PO in ERP) → RECEIVED, or REJECTED / CANCELLED.", (
        Col("request_id", "TEXT", "Request number, e.g. RR-10042", False, "('RR-' || nextval('{s}.request_no_seq'))"),
        Col("site_id", "TEXT", "Site", False),
        Col("material_id", "TEXT", "Material", False),
        Col("qty", NUM, "Requested quantity", False),
        Col("recommended_qty", NUM, "Order-up-to recommendation when raised", False, "0"),
        Col("unit_cost", NUM, "Standard cost per unit when raised", False, "0"),
        Col("supplier_id", "TEXT", "Supplier"),
        Col("need_by_date", "DATE", "Need-by date"),
        Col("status", "TEXT", "DRAFT, SUBMITTED, ORDERED, RECEIVED, REJECTED or CANCELLED", False, "'DRAFT'"),
        Col("trigger", "TEXT", "AUTO_THRESHOLD, SUGGESTED or MANUAL", False, "'MANUAL'"),
        Col("alert_id", "TEXT", "Alert that triggered it"),
        Col("requested_by", "TEXT", "Requester (user or tracker)", False),
        Col("created_at", TS, "Created at", False, "now()"),
        Col("submitted_at", TS, "Submitted for approval at"),
        Col("decided_by", "TEXT", "Approver / rejecter"),
        Col("decided_at", TS, "Decision time"),
        Col("decision_note", "TEXT", "Decision note"),
        Col("po_number", "TEXT", "Purchase order issued in ERP (simulated)"),
        Col("ordered_at", TS, "PO issued at"),
        Col("expected_receipt_date", "DATE", "Expected goods receipt"),
        Col("received_at", TS, "Goods received at"),
        Col("received_qty", NUM, "Quantity received"),
        Col("note", "TEXT", "Requester note"),
        Col("version", "INTEGER", "Optimistic-lock version", False, "1"),
        Col("updated_at", TS, "Last changed at", False, "now()"),
    ), ("request_id",), "replenishment", constraints=(
        "CONSTRAINT replenishment_request_qty_chk CHECK (qty > 0)",
        "CONSTRAINT replenishment_request_status_chk " + _in("status", REQUEST_STATUSES),
        "CONSTRAINT replenishment_request_trigger_chk " + _in("trigger", REQUEST_TRIGGERS),
        "CONSTRAINT replenishment_request_po_uq UNIQUE (po_number)",
        "CONSTRAINT replenishment_request_position_fk FOREIGN KEY (site_id, material_id) "
        "REFERENCES {s}.inventory_position (site_id, material_id)",
        "CONSTRAINT replenishment_request_supplier_fk FOREIGN KEY (supplier_id) REFERENCES {s}.supplier (supplier_id)",
        "CONSTRAINT replenishment_request_alert_fk FOREIGN KEY (alert_id) REFERENCES {s}.inventory_alert (alert_id)",
    ), after=(
        "CREATE UNIQUE INDEX IF NOT EXISTS replenishment_one_open ON {s}.replenishment_request (site_id, material_id) "
        "WHERE status IN ('DRAFT', 'SUBMITTED', 'ORDERED')",
        "CREATE INDEX IF NOT EXISTS replenishment_request_created_idx ON {s}.replenishment_request (created_at DESC)",
    )),

    Table("notification", "Email outbox: every email the tracker sends (or simulates), with the rows the Databricks SQL alert renders.", (
        Col("notification_id", "TEXT", "Email number, e.g. EM-30112", False, "('EM-' || nextval('{s}.notification_no_seq'))"),
        Col("kind", "TEXT", "LOW_STOCK, CRITICAL_STOCK, STOCKOUT, ESCALATION, REPLENISHMENT_* or TEST", False),
        Col("channel_group", "TEXT", "stock or replenishment: which Databricks SQL alert sends it", False),
        Col("status", "TEXT", "PENDING, DISPATCHING, SENT, SIMULATED or FAILED", False, "'PENDING'"),
        Col("channel", "TEXT", "DATABRICKS_SQL_ALERT, OUTBOX or SEED", False, "'OUTBOX'"),
        Col("subject", "TEXT", "Email subject (in-app preview)", False),
        Col("body_html", "TEXT", "Rendered email body (in-app preview)", False),
        Col("intended_recipient", "TEXT", "The responsible person's email", False),
        Col("intended_name", "TEXT", "The responsible person's name"),
        Col("delivered_to", "TEXT", "Where it was actually delivered (redirect / direct)"),
        Col("reason", "TEXT", "Why it was simulated, redirected or failed"),
        Col("site_id", "TEXT", "Site"),
        Col("material_id", "TEXT", "Material"),
        Col("alert_id", "TEXT", "Alert"),
        Col("request_id", "TEXT", "Replenishment request"),
        Col("batch_id", "TEXT", "Dispatch batch (one email per recipient batch)"),
        Col("job_run_id", "TEXT", "Databricks job run that evaluated the SQL alert"),
        Col("run_url", "TEXT", "Job run page"),
        Col("error", "TEXT", "Last delivery error"),
        Col("attempts", "INTEGER", "Delivery attempts", False, "0"),
        Col("dispatch_after", TS, "Earliest next delivery attempt", False, "now()"),
        Col("created_at", TS, "Queued at", False, "now()"),
        Col("sent_at", TS, "Delivered (or simulated) at"),
        Col("row_event", "TEXT", "Email table: event", False, "''"),
        Col("row_site", "TEXT", "Email table: site", False, "''"),
        Col("row_material", "TEXT", "Email table: material", False, "''"),
        Col("row_stock", "TEXT", "Email table: usable on hand", False, "''"),
        Col("row_threshold", "TEXT", "Email table: reorder point / safety stock", False, "''"),
        Col("row_cover", "TEXT", "Email table: days of cover", False, "''"),
        Col("row_request", "TEXT", "Email table: replenishment", False, "''"),
        Col("row_link", "TEXT", "Email table: deep link into the tracker", False, "''"),
    ), ("notification_id",), "alerts", constraints=(
        "CONSTRAINT notification_kind_chk " + _in("kind", NOTIFICATION_KINDS),
        "CONSTRAINT notification_status_chk " + _in("status", NOTIFICATION_STATUSES),
        "CONSTRAINT notification_channel_chk " + _in("channel", CHANNELS),
        "CONSTRAINT notification_group_chk CHECK (channel_group IN ('stock', 'replenishment'))",
    ), after=(
        "CREATE INDEX IF NOT EXISTS notification_queue_idx ON {s}.notification (status, dispatch_after) "
        "WHERE status IN ('PENDING', 'DISPATCHING')",
        "CREATE INDEX IF NOT EXISTS notification_created_idx ON {s}.notification (created_at DESC)",
    )),

    Table("activity_event", "Activity feed: what the tracker did and why (alerts, emails, requests, movements, settings).", (
        Col("event_id", "BIGSERIAL", "Event key", False),
        Col("occurred_at", TS, "When", False, "now()"),
        Col("kind", "TEXT", "Event kind, e.g. alert.opened", False),
        Col("title", "TEXT", "Headline", False),
        Col("detail", "TEXT", "Detail"),
        Col("actor", "TEXT", "Who or what"),
        Col("severity", "TEXT", "info, success, warning or danger", False, "'info'"),
        Col("entity", "TEXT", "Entity type"),
        Col("entity_id", "TEXT", "Entity id"),
        Col("site_id", "TEXT", "Site"),
        Col("material_id", "TEXT", "Material"),
    ), ("event_id",), "governance", constraints=(
        "CONSTRAINT activity_event_severity_chk CHECK (severity IN ('info', 'success', 'warning', 'danger'))",
    ), after=("CREATE INDEX IF NOT EXISTS activity_event_at_idx ON {s}.activity_event (occurred_at DESC)",)),

    Table("audit_event", "Append-only audit trail of governed changes (thresholds, routing, contacts, settings, admins, request decisions).", (
        Col("event_id", "BIGSERIAL", "Audit key", False),
        Col("occurred_at", TS, "When", False, "now()"),
        Col("actor", "TEXT", "Who", False),
        Col("action", "TEXT", "What, e.g. threshold.update", False),
        Col("entity", "TEXT", "Entity type", False),
        Col("entity_id", "TEXT", "Entity id"),
        Col("reason", "TEXT", "Why (required for governed changes)"),
        Col("before_value", "JSONB", "Before"),
        Col("after_value", "JSONB", "After"),
    ), ("event_id",), "governance", after=(
        "CREATE INDEX IF NOT EXISTS audit_event_at_idx ON {s}.audit_event (occurred_at DESC)",
    )),

    Table("app_setting", "App settings (email delivery mode, dispatcher objects, simulator).", (
        Col("key", "TEXT", "Setting key", False),
        Col("value", "JSONB", "Setting value", False),
        Col("updated_by", "TEXT", "Last changed by"),
        Col("updated_at", TS, "Last changed at", False, "now()"),
    ), ("key",), "governance"),

    Table("app_admin", "In-app admin grants (the deployer is always an admin; admins grant and revoke others).", (
        Col("email", "TEXT", "Admin email (lower case)", False),
        Col("granted_by", "TEXT", "Granted by", False),
        Col("granted_at", TS, "Granted at", False, "now()"),
        Col("reason", "TEXT", "Why", False),
        Col("revoked_by", "TEXT", "Revoked by"),
        Col("revoked_at", TS, "Revoked at"),
        Col("revoke_reason", "TEXT", "Why revoked"),
    ), ("email",), "governance", constraints=(
        "CONSTRAINT app_admin_email_chk CHECK (email = lower(email) AND position('@' IN email) > 1)",
        "CONSTRAINT app_admin_revoke_chk CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))",
    )),
)

TABLE_BY_NAME = {t.name: t for t in TABLES}

SEQUENCES = (
    ("alert_no_seq", 2001),
    ("request_no_seq", 10001),
    ("notification_no_seq", 30001),
    ("po_no_seq", 4500012001),
)

# The dispatch view the Databricks SQL alerts read through the UC catalog over this database. Only rows a
# dispatcher batch has claimed (status DISPATCHING) are visible, so each job run emails exactly its batch.
DISPATCH_VIEW = "v_email_dispatch"
DISPATCH_VIEW_SQL = """
CREATE OR REPLACE VIEW {s}.v_email_dispatch AS
SELECT notification_id, channel_group, kind, batch_id, delivered_to, created_at AS queued_at,
       row_event AS event, row_site AS site, row_material AS material, row_stock AS usable_on_hand,
       row_threshold AS threshold, row_cover AS days_of_cover, row_request AS replenishment, row_link AS link,
       coalesce(intended_name || ' <' || intended_recipient || '>', intended_recipient) AS responsible
FROM {s}.notification
WHERE status = 'DISPATCHING'
"""

DOMAINS = (
    {"id": "network", "name": "Network & materials", "summary": "Sites, the material master and approved suppliers (ERP master data)."},
    {"id": "inventory", "name": "On-hand inventory", "summary": "Live stock per site × material, the governed thresholds and the movement ledger."},
    {"id": "alerts", "name": "Alerts & email", "summary": "Below-threshold alerts and the email outbox the Databricks SQL alerts deliver from."},
    {"id": "replenishment", "name": "Replenishment", "summary": "Requests from draft to purchase order to goods receipt."},
    {"id": "routing", "name": "Responsibility routing", "summary": "Who the respective person is for each site and category."},
    {"id": "governance", "name": "Governance", "summary": "Audit trail, activity feed, settings and in-app admins."},
)

# Declared logical relationships (from = referencing end). Tests check every end exists.
RELATIONSHIPS = (
    ("material", "default_supplier_id", "supplier", "supplier_id", "default supplier"),
    ("site_responsibility", "site_id", "site", "site_id", "at site"),
    ("site_responsibility", "contact_id", "contact", "contact_id", "responsible person"),
    ("inventory_position", "site_id", "site", "site_id", "stocked at"),
    ("inventory_position", "material_id", "material", "material_id", "of material"),
    ("inventory_threshold", "(site_id,material_id)", "inventory_position", "(site_id,material_id)", "thresholds of"),
    ("inventory_movement", "(site_id,material_id)", "inventory_position", "(site_id,material_id)", "moves stock of"),
    ("inventory_alert", "(site_id,material_id)", "inventory_position", "(site_id,material_id)", "alerts on"),
    ("inventory_alert", "request_id", "replenishment_request", "request_id", "replenished by"),
    ("replenishment_request", "(site_id,material_id)", "inventory_position", "(site_id,material_id)", "replenishes"),
    ("replenishment_request", "supplier_id", "supplier", "supplier_id", "ordered from"),
    ("replenishment_request", "alert_id", "inventory_alert", "alert_id", "raised for"),
    ("notification", "alert_id", "inventory_alert", "alert_id", "emails about"),
    ("notification", "request_id", "replenishment_request", "request_id", "emails about"),
    ("notification", "site_id", "site", "site_id", "for site"),
    ("notification", "material_id", "material", "material_id", "for material"),
)


def _col_sql(c: Col, schema: str) -> str:
    parts = [f'"{c.name}"', c.type]
    if c.default is not None:
        parts.append("DEFAULT " + c.default.replace("{s}", schema))
    if not c.nullable and c.type != "BIGSERIAL":
        parts.append("NOT NULL")
    return " ".join(parts)


def _quote_literal(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def ddl(schema_ident: str) -> str:
    """The full, idempotent DDL for the app schema. ``schema_ident`` is the already-quoted schema identifier."""
    s = schema_ident
    out: list[str] = []
    for name, start in SEQUENCES:
        out.append(f"CREATE SEQUENCE IF NOT EXISTS {s}.{name} START WITH {start};")
    for t in TABLES:
        cols = [_col_sql(c, s) for c in t.columns]
        cols.append(f"CONSTRAINT {t.name}_pk PRIMARY KEY ({', '.join(t.primary_key)})")
        cols.extend(x.replace("{s}", s) for x in t.constraints)
        out.append(f"CREATE TABLE IF NOT EXISTS {s}.{t.name} (\n    " + ",\n    ".join(cols) + "\n);")
        out.extend(x.replace("{s}", s) + ";" for x in t.after)
        out.append(f"COMMENT ON TABLE {s}.{t.name} IS {_quote_literal(t.comment)};")
        for c in t.columns:
            out.append(f'COMMENT ON COLUMN {s}.{t.name}."{c.name}" IS {_quote_literal(c.comment)};')
    out.append(DISPATCH_VIEW_SQL.replace("{s}", s).strip() + ";")
    out.append(f"COMMENT ON VIEW {s}.{DISPATCH_VIEW} IS "
               + _quote_literal("Rows of the email batch being dispatched — read by the Databricks SQL alerts through Unity Catalog.") + ";")
    # Anyone with the project's superuser role (the project owner) can read the app's tables for support.
    out.append(f"""DO $grant$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'databricks_superuser') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA {s.replace("'", "''")} TO databricks_superuser';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA {s.replace("'", "''")} TO databricks_superuser';
        EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA {s.replace("'", "''")} GRANT SELECT ON TABLES TO databricks_superuser';
    END IF;
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $grant$;""")
    return "\n".join(out)
