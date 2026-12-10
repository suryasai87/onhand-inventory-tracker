// One place that says how every status / kind / channel reads on screen (label + tone), so chips agree app-wide.
import type {
  AlertStatus, BreachSeverity, DeliveryMode, MovementType, NotificationChannel, NotificationKind, NotificationStatus,
  ReplenishmentMode, RequestStatus, RequestTrigger, Responsibility, StockStatus,
} from "./types";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "twin" | "primary" | "lava";

export const STOCK_STATUS: Record<StockStatus, { label: string; tone: Tone; hint: string }> = {
  STOCKOUT: { label: "Stockout", tone: "lava", hint: "No usable stock left" },
  CRITICAL: { label: "Critical", tone: "danger", hint: "Usable stock is below safety stock" },
  LOW: { label: "Low", tone: "warning", hint: "Usable stock is at or below the reorder point" },
  OK: { label: "OK", tone: "success", hint: "Between the reorder point and the max level" },
  OVERSTOCK: { label: "Overstock", tone: "info", hint: "Above the max level" },
};
export const STOCK_ORDER: StockStatus[] = ["STOCKOUT", "CRITICAL", "LOW", "OK", "OVERSTOCK"];

export const SEVERITY: Record<BreachSeverity, { label: string; tone: Tone }> = {
  STOCKOUT: { label: "Stockout", tone: "lava" },
  CRITICAL: { label: "Critical", tone: "danger" },
  LOW: { label: "Low", tone: "warning" },
};

export const ALERT_STATUS: Record<AlertStatus, { label: string; tone: Tone }> = {
  OPEN: { label: "Open", tone: "danger" },
  ACKNOWLEDGED: { label: "Acknowledged", tone: "warning" },
  RESOLVED: { label: "Resolved", tone: "success" },
};

export const REQUEST_STATUS: Record<RequestStatus, { label: string; tone: Tone; hint: string }> = {
  DRAFT: { label: "Draft", tone: "neutral", hint: "Waiting for the owner to submit it" },
  SUBMITTED: { label: "Submitted", tone: "info", hint: "Waiting for the site approver" },
  ORDERED: { label: "Ordered", tone: "primary", hint: "Approved — a purchase order was issued in ERP" },
  RECEIVED: { label: "Received", tone: "success", hint: "Goods receipt posted; stock is back" },
  REJECTED: { label: "Rejected", tone: "danger", hint: "The approver declined it" },
  CANCELLED: { label: "Cancelled", tone: "neutral", hint: "Withdrawn before it was ordered" },
};
export const REQUEST_ORDER: RequestStatus[] = ["DRAFT", "SUBMITTED", "ORDERED", "RECEIVED", "REJECTED", "CANCELLED"];

export const TRIGGER: Record<RequestTrigger, { label: string; tone: Tone; hint: string }> = {
  AUTO_THRESHOLD: { label: "Auto", tone: "primary", hint: "Submitted automatically when the position breached its reorder point" },
  SUGGESTED: { label: "Suggested", tone: "twin", hint: "Drafted by the app on breach for the owner to review" },
  MANUAL: { label: "Manual", tone: "neutral", hint: "Raised by a person" },
};

export const NOTIFICATION_STATUS: Record<NotificationStatus, { label: string; tone: Tone; hint: string; live?: boolean }> = {
  PENDING: { label: "Pending", tone: "neutral", hint: "Queued in the Lakebase outbox", live: true },
  DISPATCHING: { label: "Dispatching", tone: "info", hint: "A Databricks job run is evaluating the SQL alert", live: true },
  SENT: { label: "Sent", tone: "success", hint: "Delivered by the Databricks SQL alert" },
  SIMULATED: { label: "Simulated", tone: "warning", hint: "Recorded in the outbox only — not emailed" },
  FAILED: { label: "Failed", tone: "danger", hint: "Delivery failed — an admin can retry" },
};

export const CHANNEL: Record<NotificationChannel, { label: string; tone: Tone; hint: string }> = {
  DATABRICKS_SQL_ALERT: { label: "Databricks SQL Alert", tone: "primary", hint: "Sent by an app-owned Databricks SQL alert over the Lakebase outbox view" },
  OUTBOX: { label: "Outbox", tone: "neutral", hint: "Kept in the Lakebase outbox (delivery off, not a workspace user, or rate limited)" },
  SEED: { label: "Seed history", tone: "neutral", hint: "Part of the seeded demo history" },
};

export const KIND: Record<NotificationKind, { label: string; tone: Tone }> = {
  LOW_STOCK: { label: "Low stock", tone: "warning" },
  CRITICAL_STOCK: { label: "Critical stock", tone: "danger" },
  STOCKOUT: { label: "Stockout", tone: "lava" },
  ESCALATION: { label: "Escalation", tone: "danger" },
  REPLENISHMENT_SUBMITTED: { label: "Approval needed", tone: "info" },
  REPLENISHMENT_ORDERED: { label: "PO issued", tone: "primary" },
  REPLENISHMENT_REJECTED: { label: "Request rejected", tone: "danger" },
  REPLENISHMENT_RECEIVED: { label: "Goods received", tone: "success" },
  TEST: { label: "Test", tone: "neutral" },
};

export const MODE: Record<ReplenishmentMode, { label: string; hint: string }> = {
  AUTO_SUBMIT: { label: "Auto-submit", hint: "A breach submits a replenishment request for approval at once" },
  SUGGEST: { label: "Suggest", hint: "A breach drafts a request for the owner to review and submit" },
  NOTIFY_ONLY: { label: "Notify only", hint: "Email only — the owner raises the request from the email link or the app" },
};

export const MOVEMENT: Record<MovementType, { label: string; hint: string; qtyLabel: string }> = {
  GOODS_ISSUE: { label: "Goods issue", hint: "Material consumed by a work order (MES)", qtyLabel: "Quantity issued" },
  GOODS_RECEIPT: { label: "Goods receipt", hint: "Material received against a PO (ERP)", qtyLabel: "Quantity received" },
  ADJUSTMENT: { label: "Adjustment (write-off)", hint: "Write-off — scrap, damage or expiry; reduces on hand", qtyLabel: "Quantity written off" },
  CYCLE_COUNT: { label: "Cycle count", hint: "Physical count (WMS) — sets on hand to the counted quantity", qtyLabel: "Counted on hand" },
};

export const RESPONSIBILITY: Record<Responsibility, { label: string; hint: string }> = {
  ALERT_OWNER: { label: "Alert owner", hint: "Gets the low / critical / stockout email and owns the position" },
  APPROVER: { label: "Approver", hint: "Approves replenishment requests (issues the PO)" },
  ESCALATION: { label: "Escalation", hint: "Emailed when a critical alert stays unacknowledged" },
};
export const RESPONSIBILITIES: Responsibility[] = ["ALERT_OWNER", "APPROVER", "ESCALATION"];

export const DELIVERY_MODE: Record<DeliveryMode, { label: string; hint: string }> = {
  redirect: { label: "Redirect", hint: "Every real email goes to one inbox (yours, for a demo). The email body says who it was meant for." },
  direct: { label: "Direct", hint: "Emails go to the responsible person when they are a workspace user; anyone else is simulated in the outbox." },
  off: { label: "Off", hint: "Nothing is emailed. Every notification is recorded in the outbox as simulated." },
};

/** ActivityEvent severity → dot / text tone. */
export const EVENT_TONE: Record<"info" | "success" | "warning" | "danger", Tone> = {
  info: "info", success: "success", warning: "warning", danger: "danger",
};
