// Typed test payloads (tests only — never imported by shipped code). Shapes follow src/lib/types.ts exactly, so a
// contract change breaks the type check here first. Every person, site and email is fictional (example.com).
import type {
  ActivityEvent, AdminsResponse, Alert, AlertsResponse, AuditResponse, Contact, DeliverySettings, Health, Me, Notification,
  NotificationDetail, NotificationsResponse, Overview, PlatformResources, Position, PositionDetail, PositionsResponse, ReplenishmentRequest,
  RequestDraft, RequestsResponse, RoutingResponse, ScenariosResponse, Site, WorkspaceUsersResponse, WriteResult,
} from "../lib/types";

export const AS_OF = "2026-12-09T08:00:00Z";
const env = { source: "lakebase" as const, as_of: AS_OF, degraded_reason: null };
const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();

export const ME_ADMIN: Me = {
  email: "dana.admin@example.com", display_name: "Dana Admin", is_admin: true, admin_source: "deployer", responsibilities: [],
  on_databricks_apps: false, version: "1.0.0", app_url: null,
};
export const ME_USER: Me = {
  email: "sam.viewer@example.com", display_name: "Sam Viewer", is_admin: false, admin_source: null, responsibilities: [],
  on_databricks_apps: false, version: "1.0.0", app_url: null,
};
export const ME_OWNER: Me = {
  ...ME_USER, email: "priya.raman@example.com", display_name: "Priya Raman",
  responsibilities: [{ site_id: "S-RAL", site_name: "Raleigh Oral Solids", category: null, responsibility: "ALERT_OWNER" }],
};

export const HEALTH: Health = {
  status: "ok", version: "1.0.0", lakebase: { ok: true, latency_ms: 4, error: null }, warehouse: { ok: true, error: null },
  migrations: { status: "applied", error: null }, seeded: true, dispatcher: { ready: true, last_error: null }, tier: "lakebase",
};

export const SITES: Site[] = [
  { site_id: "S-RAL", site_code: "RAL", name: "Raleigh Oral Solids", city: "Raleigh", country: "US", site_type: "Oral solid dose", timezone: "America/New_York" },
  { site_id: "S-COR", site_code: "COR", name: "Cork Sterile Fill-Finish", city: "Cork", country: "IE", site_type: "Sterile fill-finish", timezone: "Europe/Dublin" },
];

const PRIYA = { contact_id: "C-01", full_name: "Priya Raman", email: "priya.raman@example.com", title: "Materials planner" };
const MARCUS = { contact_id: "C-02", full_name: "Marcus Lee", email: "marcus.lee@example.com", title: "Site supply lead" };
const AOIFE = { contact_id: "C-03", full_name: "Aoife Byrne", email: "aoife.byrne@example.com", title: "Planner" };

export function position(over: Partial<Position> = {}): Position {
  return {
    site_id: "S-RAL", site_code: "RAL", site_name: "Raleigh Oral Solids", material_id: "M-API-01", sku: "API-7781", description: "Metformin HCl API",
    category: "API", uom: "kg", criticality: "A", gmp_critical: true, storage_location: "RAL-WH1-A03", on_hand: 120, allocated: 40, quarantine: 10,
    usable: 80, on_order: 0, safety_stock: 100, reorder_point: 250, max_level: 900, min_order_qty: 200, order_multiple: 50, lead_time_days: 21,
    replenishment_mode: "SUGGEST", adu: 18.5, days_of_cover: 4.3, projected_stockout_date: "2026-12-13", stockout_before_receipt: true, status: "CRITICAL",
    pct_of_reorder_point: 32, recommended_qty: 800, unit_cost: 145, value_on_hand: 17400, open_alert: { alert_id: "A-1", alert_no: "AL-2051", severity: "CRITICAL", status: "OPEN" },
    open_request: null, owner: PRIYA, last_movement_at: ago(30), threshold_updated_by: null, threshold_updated_at: null, ...over,
  };
}

export const POSITIONS: Position[] = [
  position(),
  position({ material_id: "M-EXC-02", sku: "EXC-1002", description: "Microcrystalline cellulose", category: "Excipient", on_hand: 0, allocated: 0, usable: 0, status: "STOCKOUT",
    days_of_cover: 0, open_alert: { alert_id: "A-2", alert_no: "AL-2052", severity: "STOCKOUT", status: "OPEN" }, open_request: { request_id: "R-2", request_no: "RR-10062", status: "SUBMITTED", qty: 600 } }),
  position({ material_id: "M-PKG-03", sku: "PKG-3300", description: "HDPE bottle 60 cc", category: "Primary packaging", uom: "EA", on_hand: 9000, allocated: 1000, usable: 8000,
    safety_stock: 4000, reorder_point: 9000, max_level: 30000, status: "LOW", days_of_cover: 9, stockout_before_receipt: false, open_alert: { alert_id: "A-3", alert_no: "AL-2053", severity: "LOW", status: "ACKNOWLEDGED" } }),
  position({ site_id: "S-COR", site_code: "COR", site_name: "Cork Sterile Fill-Finish", material_id: "M-CON-04", sku: "CON-4410", description: "0.22 µm sterilising filter", category: "Process consumable",
    uom: "EA", on_hand: 600, allocated: 0, usable: 600, safety_stock: 100, reorder_point: 200, max_level: 800, status: "OK", days_of_cover: 40, open_alert: null, owner: AOIFE,
    stockout_before_receipt: false, projected_stockout_date: null, recommended_qty: 0 }),
  position({ site_id: "S-COR", site_code: "COR", site_name: "Cork Sterile Fill-Finish", material_id: "M-MRO-05", sku: "MRO-5501", description: "Filling needle set", category: "MRO spare",
    uom: "EA", on_hand: 95, allocated: 0, usable: 95, safety_stock: 10, reorder_point: 20, max_level: 60, status: "OVERSTOCK", days_of_cover: 300, open_alert: null, owner: AOIFE,
    stockout_before_receipt: false, projected_stockout_date: null, recommended_qty: 0 }),
];

export const POSITIONS_RESPONSE: PositionsResponse = { ...env, rows: POSITIONS, categories: ["API", "Excipient", "Primary packaging", "Process consumable", "MRO spare"], sites: SITES };

export const EVENTS: ActivityEvent[] = [
  { at: ago(2), kind: "alert.opened", title: "Alert AL-2051 opened (CRITICAL)", detail: "API-7781 at RAL — 80 kg usable vs reorder point 250 kg", actor: "assessment", severity: "danger", entity: "alert", entity_id: "A-1", site_id: "S-RAL", material_id: "M-API-01" },
  { at: ago(2), kind: "email.queued", title: "Email queued for Priya Raman", detail: "CRITICAL_STOCK · via Databricks SQL Alert", actor: null, severity: "warning", entity: "notification", entity_id: "N-1", site_id: "S-RAL", material_id: "M-API-01" },
  { at: ago(1), kind: "request.created", title: "Replenishment RR-10061 drafted", detail: "800 kg suggested", actor: "assessment", severity: "info", entity: "request", entity_id: "R-1", site_id: "S-RAL", material_id: "M-API-01" },
];

export const OVERVIEW: Overview = {
  ...env,
  kpis: { sites: 2, positions: 5, below_threshold: 3, critical: 2, stockouts: 1, open_alerts: 3, open_requests: 2, awaiting_approval: 1, value_on_hand: 250000,
    value_at_risk: 116000, emails_sent_24h: 7, emails_simulated_24h: 4, emails_pending: 1 },
  sites: [
    { ...SITES[0], positions: 3, counts: { STOCKOUT: 1, CRITICAL: 1, LOW: 1, OK: 0, OVERSTOCK: 0 }, open_alerts: 3, open_requests: 2, health_pct: 0, value_on_hand: 150000, owner: PRIYA },
    { ...SITES[1], positions: 2, counts: { STOCKOUT: 0, CRITICAL: 0, LOW: 0, OK: 1, OVERSTOCK: 1 }, open_alerts: 0, open_requests: 0, health_pct: 100, value_on_hand: 100000, owner: AOIFE },
  ],
  hot_list: POSITIONS.slice(0, 3),
  by_category: [{ category: "API", positions: 1, below_threshold: 1 }, { category: "Excipient", positions: 1, below_threshold: 1 }, { category: "MRO spare", positions: 1, below_threshold: 0 }],
  activity: EVENTS,
  dispatch: { mode: "redirect", redirect_to: "dana.admin@example.com", ready: true, channel: "DATABRICKS_SQL_ALERT", last_error: null, last_dispatch_at: ago(3),
    pending: 1, sent_24h: 7, simulated_24h: 4, failed_24h: 0 },
};

export function request(over: Partial<ReplenishmentRequest> = {}): ReplenishmentRequest {
  return {
    request_id: "R-1", request_no: "RR-10061", site_id: "S-RAL", site_code: "RAL", site_name: "Raleigh Oral Solids", material_id: "M-API-01", sku: "API-7781",
    description: "Metformin HCl API", category: "API", uom: "kg", qty: 800, recommended_qty: 800, unit_cost: 145, est_value: 116000,
    supplier: { supplier_id: "SUP-1", name: "Northwind Fine Chemicals" }, need_by_date: "2026-12-30", status: "DRAFT", trigger: "SUGGESTED", alert_id: "A-1",
    alert_no: "AL-2051", requested_by: "assessment", created_at: ago(60), submitted_at: null, decided_by: null, decided_at: null, decision_note: null, po_number: null,
    ordered_at: null, expected_receipt_date: null, received_at: null, received_qty: null, note: null, approver: MARCUS, can_approve: true, version: 3, ...over,
  };
}

export const REQUESTS: ReplenishmentRequest[] = [
  request(),
  request({ request_id: "R-2", request_no: "RR-10062", material_id: "M-EXC-02", sku: "EXC-1002", description: "Microcrystalline cellulose", status: "SUBMITTED", trigger: "AUTO_THRESHOLD", can_approve: false, version: 5 }),
  request({ request_id: "R-3", request_no: "RR-10063", status: "SUBMITTED", trigger: "MANUAL", can_approve: true, version: 7, sku: "PKG-3300", material_id: "M-PKG-03" }),
  request({ request_id: "R-4", request_no: "RR-10050", status: "ORDERED", po_number: "4500012345", expected_receipt_date: "2026-12-20", version: 2, sku: "CON-4410", material_id: "M-CON-04" }),
  request({ request_id: "R-5", request_no: "RR-10040", status: "RECEIVED", po_number: "4500012001", received_qty: 800, version: 4 }),
  request({ request_id: "R-6", request_no: "RR-10030", status: "REJECTED", decided_by: "marcus.lee@example.com", decision_note: "Duplicate", version: 2 }),
];
export const REQUESTS_RESPONSE: RequestsResponse = { ...env, rows: REQUESTS, counts: { DRAFT: 1, SUBMITTED: 2, ORDERED: 1, RECEIVED: 1, REJECTED: 1, CANCELLED: 0 } };

export function alert(over: Partial<Alert> = {}): Alert {
  return {
    alert_id: "A-1", alert_no: "AL-2051", site_id: "S-RAL", site_code: "RAL", site_name: "Raleigh Oral Solids", material_id: "M-API-01", sku: "API-7781",
    description: "Metformin HCl API", category: "API", uom: "kg", severity: "CRITICAL", status: "OPEN", opened_at: ago(120), updated_at: ago(60), on_hand_at_open: 90,
    usable_now: 80, reorder_point: 250, safety_stock: 100, days_of_cover: 4.3, projected_stockout_date: "2026-12-13", recommended_qty: 800, owner: PRIYA,
    acknowledged_by: null, acknowledged_at: null, ack_note: null, resolved_at: null, resolution: null, request: null,
    notifications: [
      { notification_id: "N-1", kind: "CRITICAL_STOCK", status: "SENT", intended_recipient: "priya.raman@example.com", delivered_to: "dana.admin@example.com", sent_at: ago(100) },
      { notification_id: "N-2", kind: "ESCALATION", status: "SIMULATED", intended_recipient: "marcus.lee@example.com", delivered_to: null, sent_at: null },
    ],
    ...over,
  };
}
export const ALERTS: Alert[] = [
  alert(),
  alert({ alert_id: "A-2", alert_no: "AL-2052", severity: "STOCKOUT", sku: "EXC-1002", material_id: "M-EXC-02", request: { request_id: "R-2", request_no: "RR-10062", status: "SUBMITTED", qty: 600 },
    notifications: [{ notification_id: "N-3", kind: "STOCKOUT", status: "DISPATCHING", intended_recipient: "priya.raman@example.com", delivered_to: null, sent_at: null }] }),
];
export const ALERTS_RESPONSE: AlertsResponse = { ...env, rows: ALERTS, counts: { OPEN: 2, ACKNOWLEDGED: 1, RESOLVED: 12 } };

export const DETAIL: PositionDetail = {
  ...env,
  position: POSITIONS[0],
  site: SITES[0],
  material: { material_id: "M-API-01", sku: "API-7781", description: "Metformin HCl API", category: "API", uom: "kg", unit_cost: 145, criticality: "A", gmp_critical: true, default_supplier_id: "SUP-1" },
  supplier: { supplier_id: "SUP-1", name: "Northwind Fine Chemicals", country: "DE", lead_time_days: 21, contact_email: "orders@example.com" },
  history: Array.from({ length: 60 }, (_, i) => ({ date: new Date(Date.UTC(2026, 9, 11 + i)).toISOString().slice(0, 10), on_hand: 900 - i * 13, issued: 13 + (i % 3), received: i === 20 ? 400 : 0 })),
  movements: [
    { movement_id: "MV-1", site_id: "S-RAL", material_id: "M-API-01", movement_type: "GOODS_ISSUE", qty: -40, on_hand_after: 120, reference: "WO-88120", source: "MES", actor: "mes-integration", note: null, created_at: ago(30) },
    { movement_id: "MV-2", site_id: "S-RAL", material_id: "M-API-01", movement_type: "GOODS_RECEIPT", qty: 400, on_hand_after: 160, reference: "4500011999", source: "ERP", actor: "erp-integration", note: null, created_at: ago(2000) },
  ],
  alerts: [ALERTS[0]],
  requests: [REQUESTS[0]],
  routing: { alert_owner: PRIYA, approver: MARCUS, escalation: null },
};

export const DRAFT: RequestDraft = {
  ...env, position: POSITIONS[0], suggested_qty: 800, need_by_date: "2026-12-30",
  supplier: { supplier_id: "SUP-1", name: "Northwind Fine Chemicals", country: "DE", lead_time_days: 21, contact_email: "orders@example.com" },
  existing_open_request: null, alert: { alert_id: "A-1", alert_no: "AL-2051", severity: "CRITICAL", status: "OPEN" },
};

export function notification(over: Partial<Notification> = {}): Notification {
  return {
    notification_id: "N-1", kind: "CRITICAL_STOCK", status: "SENT", channel: "DATABRICKS_SQL_ALERT", subject: "CRITICAL: API-7781 at Raleigh Oral Solids is below safety stock",
    intended_recipient: "priya.raman@example.com", intended_name: "Priya Raman", delivered_to: "dana.admin@example.com", reason: "redirect mode", site_id: "S-RAL",
    site_name: "Raleigh Oral Solids", material_id: "M-API-01", sku: "API-7781", description: "Metformin HCl API", alert_id: "A-1", alert_no: "AL-2051", request_id: null,
    request_no: null, batch_id: "B-1", job_run_id: "918273", run_url: "https://workspace.example.com/jobs/1/runs/918273", error: null, created_at: ago(100), sent_at: ago(99),
    attempts: 1, ...over,
  };
}
export const NOTIFICATIONS: Notification[] = [
  notification(),
  notification({ notification_id: "N-2", kind: "ESCALATION", status: "SIMULATED", channel: "OUTBOX", intended_recipient: "marcus.lee@example.com", intended_name: "Marcus Lee",
    delivered_to: null, reason: "Not a workspace user", job_run_id: null, run_url: null, subject: "ESCALATION: AL-2051 unacknowledged" }),
  notification({ notification_id: "N-4", kind: "REPLENISHMENT_SUBMITTED", status: "FAILED", channel: "DATABRICKS_SQL_ALERT", intended_recipient: "marcus.lee@example.com",
    intended_name: "Marcus Lee", delivered_to: null, reason: null, error: "SQL warehouse is stopped", job_run_id: null, run_url: null, subject: "Approval needed: RR-10062", attempts: 3 }),
  notification({ notification_id: "N-5", kind: "TEST", status: "PENDING", channel: "DATABRICKS_SQL_ALERT", intended_recipient: "dana.admin@example.com", intended_name: null,
    delivered_to: null, reason: null, job_run_id: null, run_url: null, subject: "Test email from On-hand Inventory Tracker", sent_at: null, attempts: 0 }),
];
export const NOTIFICATIONS_RESPONSE: NotificationsResponse = { ...env, rows: NOTIFICATIONS, counts: { PENDING: 1, DISPATCHING: 0, SENT: 1, SIMULATED: 1, FAILED: 1 } };
export const NOTIFICATION_DETAIL: NotificationDetail = {
  ...env, notification: NOTIFICATIONS[0],
  body_html: "<html><body><h1>CRITICAL stock</h1><p>API-7781 at Raleigh Oral Solids</p><script>window.parent.hacked = true</script></body></html>",
};

export const WRITE_RESULT: WriteResult = { movements: DETAIL.movements.slice(0, 1), positions: [POSITIONS[0]], events: EVENTS };

export const SCENARIOS: ScenariosResponse = {
  ...env,
  rows: [{ scenario_id: "SC-1", title: "Campaign start at Raleigh", description: "A 3-batch metformin campaign consumes API and excipient.", site_id: "S-RAL", site_name: "Raleigh Oral Solids",
    lines: [{ material_id: "M-API-01", sku: "API-7781", description: "Metformin HCl API", qty: 120, uom: "kg" }, { material_id: "M-EXC-02", sku: "EXC-1002", description: "Microcrystalline cellulose", qty: 80, uom: "kg" }] }],
};

export const CONTACTS: Contact[] = [
  { ...PRIYA, phone: null, active: true, is_workspace_user: true },
  { ...MARCUS, phone: "+1 555 0100", active: true, is_workspace_user: false },
  { ...AOIFE, phone: null, active: true, is_workspace_user: null },
];
export const ROUTING: RoutingResponse = {
  ...env, sites: SITES, categories: ["API", "Excipient"], contacts: CONTACTS,
  assignments: [
    { site_id: "S-RAL", category: null, responsibility: "ALERT_OWNER", contact_id: "C-01", updated_by: null, updated_at: null },
    { site_id: "S-RAL", category: null, responsibility: "APPROVER", contact_id: "C-02", updated_by: null, updated_at: null },
    { site_id: "S-RAL", category: "API", responsibility: "ALERT_OWNER", contact_id: "C-03", updated_by: "dana.admin@example.com", updated_at: ago(500) },
    { site_id: "S-COR", category: null, responsibility: "ALERT_OWNER", contact_id: "C-03", updated_by: null, updated_at: null },
  ],
};

export const DELIVERY: DeliverySettings = {
  ...env, mode: "redirect", redirect_to: "dana.admin@example.com", rate_limit_per_hour: 30, coalesce_seconds: 60,
  dispatcher: { ready: true, channel: "DATABRICKS_SQL_ALERT", warehouse_id: "wh-123", last_error: null, last_dispatch_at: ago(3), sent_last_hour: 2,
    alerts: [{ key: "stock", title: "OIT · stock alert email", alert_id: "al-1", query_id: "q-1", url: "https://workspace.example.com/sql/alerts/al-1" }] },
  simulator: { enabled: false, interval_s: 60, last_tick_at: null }, sweep: { interval_s: 300, last_run_at: ago(4), last_result: "0 escalations" },
};

export const ADMINS: AdminsResponse = {
  ...env, admins: [
    { email: "dana.admin@example.com", source: "deployer", granted_by: null, granted_at: null, reason: null, removable: false },
    { email: "lee.ops@example.com", source: "granted", granted_by: "dana.admin@example.com", granted_at: ago(1000), reason: "Demo co-presenter", removable: true },
  ],
};
export const WORKSPACE_USERS: WorkspaceUsersResponse = { users: [{ email: "jordan.kim@example.com", display_name: "Jordan Kim" }, { email: "jo.smith@example.com", display_name: null }], source: "scim", reason: null };

export const AUDIT: AuditResponse = {
  ...env, rows: [
    { event_id: "E-1", at: ago(20), actor: "dana.admin@example.com", action: "threshold.update", entity: "inventory_threshold", entity_id: "S-RAL/M-API-01", reason: "New campaign",
      before: { reorder_point: 200, max_level: 900 }, after: { reorder_point: 250, max_level: 900 } },
  ],
};

export const RESOURCES: PlatformResources = {
  groups: [
    { title: "Lakebase", items: [{ label: "Project", value: "oit-lakebase", url: "https://workspace.example.com/lakebase/projects/oit" }, { label: "Schema", value: "oit", url: null }] },
    { title: "Compute", items: [{ label: "App", value: "onhand-inventory-tracker", url: "https://workspace.example.com/apps/onhand-inventory-tracker" }] },
  ],
};

/** Envelope-only error body as the backend sends it. */
export const err = (status: number, detail: string, code = "error") => ({ __status: status, __body: { detail, code } });

/** Every read the shell + pages make, answered from the fixtures above. */
export function allReads(me: Me = ME_ADMIN): Record<string, unknown> {
  return {
    "/api/me": me, "/api/health": HEALTH, "/api/overview": OVERVIEW, "/api/positions/S-RAL/M-API-01": DETAIL, "/api/positions": POSITIONS_RESPONSE,
    "/api/alerts": ALERTS_RESPONSE, "/api/requests/draft": DRAFT, "/api/requests": REQUESTS_RESPONSE, "/api/notifications": NOTIFICATIONS_RESPONSE,
    "/api/notifications/N-1": NOTIFICATION_DETAIL, "/api/scenarios": SCENARIOS, "/api/routing": ROUTING, "/api/settings/delivery": DELIVERY,
    "/api/admins": ADMINS, "/api/directory/workspace-users": WORKSPACE_USERS, "/api/audit": AUDIT, "/api/platform/resources": RESOURCES,
  };
}
