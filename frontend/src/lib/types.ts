// API contract between the FastAPI backend (app/backend) and the React UI.
// The backend's pydantic-free dict payloads follow these shapes exactly; docs/API_CONTRACT.md lists the routes.
// Every GET answers 200 with an Envelope (reads never 5xx; a degraded read says so in `source` +
// `degraded_reason`). Writes answer 2xx or {detail, code} with 400 → 503 → 403 → 404 → 409.

export type Source = "lakebase" | "warehouse" | "synthetic";

export interface Envelope {
  source: Source;
  as_of: string | null; // ISO timestamp (UTC, "Z") of the read
  degraded_reason?: string | null;
}

export interface ApiError {
  detail: string;
  code: string;
}

// ------------------------------------------------------------------ enums
export type StockStatus = "STOCKOUT" | "CRITICAL" | "LOW" | "OK" | "OVERSTOCK";
export type BreachSeverity = "STOCKOUT" | "CRITICAL" | "LOW";
/** AUTO_SUBMIT: breach submits a request for approval at once; SUGGEST: breach drafts one for the owner to
 *  submit; NOTIFY_ONLY: email only, the owner raises the request (from the email link or the app). */
export type ReplenishmentMode = "AUTO_SUBMIT" | "SUGGEST" | "NOTIFY_ONLY";
export type RequestStatus = "DRAFT" | "SUBMITTED" | "ORDERED" | "RECEIVED" | "REJECTED" | "CANCELLED";
export type RequestTrigger = "AUTO_THRESHOLD" | "SUGGESTED" | "MANUAL";
export type AlertStatus = "OPEN" | "ACKNOWLEDGED" | "RESOLVED";
export type NotificationStatus = "PENDING" | "DISPATCHING" | "SENT" | "SIMULATED" | "FAILED";
export type NotificationKind =
  | "LOW_STOCK"
  | "CRITICAL_STOCK"
  | "STOCKOUT"
  | "ESCALATION"
  | "REPLENISHMENT_SUBMITTED"
  | "REPLENISHMENT_ORDERED"
  | "REPLENISHMENT_REJECTED"
  | "REPLENISHMENT_RECEIVED"
  | "TEST";
export type NotificationChannel = "DATABRICKS_SQL_ALERT" | "OUTBOX" | "SEED";
export type Responsibility = "ALERT_OWNER" | "APPROVER" | "ESCALATION";
export type MovementType = "GOODS_ISSUE" | "GOODS_RECEIPT" | "ADJUSTMENT" | "CYCLE_COUNT";
export type MovementSource = "MES" | "ERP" | "WMS" | "APP" | "SIMULATOR" | "SEED";
/** redirect: every real email goes to `redirect_to` (the table inside says who it was meant for);
 *  direct: to the responsible person when they are a workspace user, else simulated; off: outbox only. */
export type DeliveryMode = "redirect" | "direct" | "off";

// ------------------------------------------------------------------ master data
export interface Site {
  site_id: string;
  site_code: string; // e.g. "RAL"
  name: string; // e.g. "Raleigh Oral Solids"
  city: string;
  country: string;
  site_type: string; // "Oral solid dose" | "Sterile fill-finish" | "API synthesis" | "Biologics drug substance" | "Device assembly"
  timezone: string;
}

export interface Material {
  material_id: string;
  sku: string;
  description: string;
  category: string; // "API" | "Excipient" | "Primary packaging" | "Secondary packaging" | "Process consumable" | "MRO spare"
  uom: string; // "kg" | "EA" | "L" | "roll"
  unit_cost: number;
  criticality: "A" | "B" | "C";
  gmp_critical: boolean;
  default_supplier_id: string | null;
}

export interface Supplier {
  supplier_id: string;
  name: string;
  country: string;
  lead_time_days: number;
  contact_email: string;
}

export interface Contact {
  contact_id: string;
  full_name: string;
  email: string;
  title: string;
  phone: string | null;
  active: boolean;
  is_workspace_user: boolean | null; // null = not checked yet
}

export interface PersonRef {
  contact_id: string;
  full_name: string;
  email: string;
  title: string;
}

export interface Ref {
  request_id: string;
  request_no: string; // "RR-10042"
  status: RequestStatus;
  qty: number;
}

export interface AlertRef {
  alert_id: string;
  alert_no: string; // "AL-2041"
  severity: BreachSeverity;
  status: AlertStatus;
}

// ------------------------------------------------------------------ positions
export interface Position {
  site_id: string;
  site_code: string;
  site_name: string;
  material_id: string;
  sku: string;
  description: string;
  category: string;
  uom: string;
  criticality: "A" | "B" | "C";
  gmp_critical: boolean;
  storage_location: string;
  on_hand: number; // unrestricted stock
  allocated: number; // reserved for released work orders
  quarantine: number; // QC hold — not usable
  usable: number; // on_hand - allocated (what the thresholds are compared with)
  on_order: number; // qty on ORDERED requests not yet received
  safety_stock: number;
  reorder_point: number;
  max_level: number;
  min_order_qty: number;
  order_multiple: number;
  lead_time_days: number;
  replenishment_mode: ReplenishmentMode;
  adu: number; // average daily usage, last 28 days
  days_of_cover: number | null; // usable / adu
  projected_stockout_date: string | null; // YYYY-MM-DD
  stockout_before_receipt: boolean; // cover < lead time and nothing on order arrives in time
  status: StockStatus;
  pct_of_reorder_point: number | null; // usable / reorder_point * 100
  recommended_qty: number; // 0 when no reorder is needed
  unit_cost: number;
  value_on_hand: number;
  open_alert: AlertRef | null;
  open_request: Ref | null;
  owner: PersonRef | null; // ALERT_OWNER for this site × category
  last_movement_at: string | null;
  threshold_updated_by: string | null;
  threshold_updated_at: string | null;
}

export interface PositionsResponse extends Envelope {
  rows: Position[];
  categories: string[];
  sites: Site[];
}

export interface HistoryPoint {
  date: string; // YYYY-MM-DD
  on_hand: number; // end-of-day on hand
  issued: number; // positive qty consumed that day
  received: number; // positive qty received that day
}

export interface Movement {
  movement_id: string;
  site_id: string;
  material_id: string;
  movement_type: MovementType;
  qty: number; // signed: issues negative, receipts positive
  on_hand_after: number;
  reference: string | null; // work order / PO / count id
  source: MovementSource;
  actor: string;
  note: string | null;
  created_at: string;
}

export interface Routing3 {
  alert_owner: PersonRef | null;
  approver: PersonRef | null;
  escalation: PersonRef | null;
}

export interface PositionDetail extends Envelope {
  position: Position;
  site: Site;
  material: Material;
  supplier: Supplier | null;
  history: HistoryPoint[]; // last 60 days, oldest first
  movements: Movement[]; // newest first, max 40
  alerts: Alert[]; // newest first, max 20
  requests: ReplenishmentRequest[]; // newest first, max 20
  routing: Routing3;
}

// ------------------------------------------------------------------ alerts
export interface NotificationRef {
  notification_id: string;
  kind: NotificationKind;
  status: NotificationStatus;
  intended_recipient: string;
  delivered_to: string | null;
  sent_at: string | null;
}

export interface Alert {
  alert_id: string;
  alert_no: string;
  site_id: string;
  site_code: string;
  site_name: string;
  material_id: string;
  sku: string;
  description: string;
  category: string;
  uom: string;
  severity: BreachSeverity;
  status: AlertStatus;
  opened_at: string;
  updated_at: string;
  on_hand_at_open: number;
  usable_now: number | null;
  reorder_point: number;
  safety_stock: number;
  days_of_cover: number | null;
  projected_stockout_date: string | null;
  recommended_qty: number;
  owner: PersonRef | null;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  ack_note: string | null;
  resolved_at: string | null;
  resolution: string | null;
  request: Ref | null;
  notifications: NotificationRef[];
}

export interface AlertsResponse extends Envelope {
  rows: Alert[];
  counts: Record<AlertStatus, number>;
}

// ------------------------------------------------------------------ replenishment
export interface ReplenishmentRequest {
  request_id: string;
  request_no: string;
  site_id: string;
  site_code: string;
  site_name: string;
  material_id: string;
  sku: string;
  description: string;
  category: string;
  uom: string;
  qty: number;
  recommended_qty: number;
  unit_cost: number;
  est_value: number;
  supplier: { supplier_id: string; name: string } | null;
  need_by_date: string | null;
  status: RequestStatus;
  trigger: RequestTrigger;
  alert_id: string | null;
  alert_no: string | null;
  requested_by: string;
  created_at: string;
  submitted_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  po_number: string | null; // simulated ERP PO, e.g. "4500012345"
  ordered_at: string | null;
  expected_receipt_date: string | null;
  received_at: string | null;
  received_qty: number | null;
  note: string | null;
  approver: PersonRef | null;
  can_approve: boolean; // for the caller: admin, or the site's APPROVER
  version: number;
}

export interface RequestsResponse extends Envelope {
  rows: ReplenishmentRequest[];
  counts: Record<RequestStatus, number>;
}

/** GET /api/requests/draft?site_id=&material_id=&alert_id= — pre-filled form for "Raise replenishment". */
export interface RequestDraft extends Envelope {
  position: Position;
  suggested_qty: number;
  need_by_date: string;
  supplier: Supplier | null;
  existing_open_request: Ref | null; // a request is already open → the UI links to it instead
  alert: AlertRef | null;
}

// ------------------------------------------------------------------ notifications (email outbox)
export interface Notification {
  notification_id: string;
  kind: NotificationKind;
  status: NotificationStatus;
  channel: NotificationChannel;
  subject: string;
  intended_recipient: string;
  intended_name: string | null;
  delivered_to: string | null;
  reason: string | null; // why it was simulated / redirected / failed
  site_id: string | null;
  site_name: string | null;
  material_id: string | null;
  sku: string | null;
  description: string | null;
  alert_id: string | null;
  alert_no: string | null;
  request_id: string | null;
  request_no: string | null;
  batch_id: string | null;
  job_run_id: string | null;
  run_url: string | null; // Databricks job run that evaluated the SQL alert and sent the email
  error: string | null;
  created_at: string;
  sent_at: string | null;
  attempts: number;
}

export interface NotificationsResponse extends Envelope {
  rows: Notification[];
  counts: Record<NotificationStatus, number>;
}

export interface NotificationDetail extends Envelope {
  notification: Notification;
  body_html: string; // the rendered email preview (same rows the Databricks SQL alert sends)
}

// ------------------------------------------------------------------ overview
export interface DispatchStatus {
  mode: DeliveryMode;
  redirect_to: string | null;
  ready: boolean; // SQL alerts + warehouse in place, so real emails can go out
  channel: NotificationChannel; // DATABRICKS_SQL_ALERT when ready, else OUTBOX
  last_error: string | null;
  last_dispatch_at: string | null;
  pending: number;
  sent_24h: number;
  simulated_24h: number;
  failed_24h: number;
}

export interface SiteHealth extends Site {
  positions: number;
  counts: Record<StockStatus, number>;
  open_alerts: number;
  open_requests: number;
  health_pct: number; // share of positions OK/OVERSTOCK, 0–100
  value_on_hand: number;
  owner: PersonRef | null; // site-level ALERT_OWNER (category = null)
}

export interface ActivityEvent {
  at: string;
  kind: string; // "alert.opened" | "alert.escalated" | "alert.resolved" | "email.sent" | "email.simulated" | "request.created" | "request.submitted" | "request.ordered" | "request.received" | "request.rejected" | "movement" | "threshold.updated" | ...
  title: string;
  detail: string | null;
  actor: string | null;
  severity: "info" | "success" | "warning" | "danger";
  entity: string | null; // "alert" | "request" | "notification" | "position" | ...
  entity_id: string | null;
  site_id: string | null;
  material_id: string | null;
}

export interface Overview extends Envelope {
  kpis: {
    sites: number;
    positions: number;
    below_threshold: number; // LOW + CRITICAL + STOCKOUT
    critical: number; // CRITICAL + STOCKOUT
    stockouts: number;
    open_alerts: number;
    open_requests: number; // DRAFT + SUBMITTED + ORDERED
    awaiting_approval: number; // SUBMITTED
    value_on_hand: number;
    value_at_risk: number; // recommended_qty * unit_cost over breached positions
    emails_sent_24h: number;
    emails_simulated_24h: number;
    emails_pending: number;
  };
  sites: SiteHealth[];
  hot_list: Position[]; // top 12 breached positions: severity, then days_of_cover
  by_category: { category: string; positions: number; below_threshold: number }[];
  activity: ActivityEvent[]; // latest 25
  dispatch: DispatchStatus;
}

// ------------------------------------------------------------------ writes
export interface MovementInput {
  site_id: string;
  material_id: string;
  movement_type: MovementType;
  qty: number; // > 0; the backend signs it (issues negative). CYCLE_COUNT = the counted on-hand quantity
  reference?: string | null;
  note?: string | null;
}

/** POST /api/movements, POST /api/requests/{id}/receive and POST /api/scenarios/{id}/run all answer this. */
export interface WriteResult {
  movements: Movement[];
  positions: Position[]; // the positions after the write (re-assessed)
  events: ActivityEvent[]; // what the assessment did: alert opened / escalated / resolved, email queued, request drafted…
}

export interface ThresholdInput {
  safety_stock: number;
  reorder_point: number;
  max_level: number;
  min_order_qty: number;
  order_multiple: number;
  lead_time_days: number;
  replenishment_mode: ReplenishmentMode;
  reason: string; // required (audit)
}

export interface RequestInput {
  site_id: string;
  material_id: string;
  qty: number;
  need_by_date?: string | null;
  note?: string | null;
  alert_id?: string | null;
  submit: boolean; // true = DRAFT → SUBMITTED in one step (emails the approver)
}

export interface Scenario {
  scenario_id: string;
  title: string;
  description: string;
  site_id: string;
  site_name: string;
  lines: { material_id: string; sku: string; description: string; qty: number; uom: string }[];
}

export interface ScenariosResponse extends Envelope {
  rows: Scenario[];
}

// ------------------------------------------------------------------ routing, settings, admin
export interface Assignment {
  site_id: string;
  category: string | null; // null = every category at the site
  responsibility: Responsibility;
  contact_id: string;
  updated_by: string | null;
  updated_at: string | null;
}

export interface RoutingResponse extends Envelope {
  sites: Site[];
  categories: string[];
  contacts: Contact[];
  assignments: Assignment[];
}

export interface AssignmentInput {
  site_id: string;
  category: string | null;
  responsibility: Responsibility;
  contact_id: string;
  reason: string;
}

export interface ContactInput {
  full_name: string;
  email: string;
  title: string;
  phone?: string | null;
  active?: boolean;
}

export interface DeliverySettings extends Envelope {
  mode: DeliveryMode;
  redirect_to: string | null;
  rate_limit_per_hour: number;
  coalesce_seconds: number;
  dispatcher: {
    ready: boolean;
    channel: NotificationChannel;
    warehouse_id: string | null;
    alerts: { key: string; title: string; alert_id: string | null; query_id: string | null; url: string | null }[];
    last_error: string | null;
    last_dispatch_at: string | null;
    sent_last_hour: number;
  };
  simulator: { enabled: boolean; interval_s: number; last_tick_at: string | null };
  sweep: { interval_s: number; last_run_at: string | null; last_result: string | null };
}

export interface DeliverySettingsInput {
  mode: DeliveryMode;
  redirect_to: string | null;
  rate_limit_per_hour: number;
  coalesce_seconds: number;
  simulator_enabled: boolean;
  simulator_interval_s: number;
  reason: string;
}

export interface Me {
  email: string;
  display_name: string | null;
  is_admin: boolean;
  admin_source: "deployer" | "bootstrap" | "granted" | null;
  responsibilities: { site_id: string; site_name: string; category: string | null; responsibility: Responsibility }[];
  on_databricks_apps: boolean;
  version: string;
  app_url: string | null;
}

export interface AdminRow {
  email: string;
  source: "deployer" | "bootstrap" | "granted";
  granted_by: string | null;
  granted_at: string | null;
  reason: string | null;
  removable: boolean;
}

export interface AdminsResponse extends Envelope {
  admins: AdminRow[];
}

export interface WorkspaceUsersResponse {
  users: { email: string; display_name: string | null }[];
  source: "scim" | "none";
  reason: string | null;
}

export interface AuditRow {
  event_id: string;
  at: string;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  reason: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface AuditResponse extends Envelope {
  rows: AuditRow[];
}

export interface PlatformResources {
  groups: { title: string; items: { label: string; value: string; url: string | null }[] }[];
}

export interface Health {
  status: "ok" | "degraded";
  version: string;
  lakebase: { ok: boolean; latency_ms: number | null; error: string | null };
  warehouse: { ok: boolean | null; error: string | null };
  migrations: { status: string; error: string | null };
  seeded: boolean;
  dispatcher: { ready: boolean; last_error: string | null };
  tier: Source;
}
