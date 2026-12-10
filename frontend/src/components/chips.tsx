// Domain chips: one component per status vocabulary so every page reads the same way.
import { Mail } from "lucide-react";
import { Link } from "react-router-dom";
import {
  ALERT_STATUS, CHANNEL, KIND, NOTIFICATION_STATUS, REQUEST_STATUS, SEVERITY, STOCK_STATUS, TRIGGER,
} from "../lib/status";
import type {
  AlertRef, AlertStatus, BreachSeverity, NotificationChannel, NotificationKind, NotificationRef, NotificationStatus,
  PersonRef, Ref, RequestStatus, RequestTrigger, StockStatus,
} from "../lib/types";
import { StatusChip, TONE_CLASS } from "./StatusChip";
import { Tooltip } from "./Tooltip";

export function StockChip({ status }: { status: StockStatus }) {
  const m = STOCK_STATUS[status] ?? { label: status, tone: "neutral" as const, hint: "" };
  return <StatusChip label={m.label} tone={m.tone} title={m.hint} testId="stock-chip" />;
}

export function SeverityChip({ severity }: { severity: BreachSeverity }) {
  const m = SEVERITY[severity] ?? { label: severity, tone: "neutral" as const };
  return <StatusChip label={m.label} tone={m.tone} testId="severity-chip" />;
}

export function AlertStatusChip({ status }: { status: AlertStatus }) {
  const m = ALERT_STATUS[status] ?? { label: status, tone: "neutral" as const };
  return <StatusChip label={m.label} tone={m.tone} testId="alert-status-chip" />;
}

export function RequestStatusChip({ status }: { status: RequestStatus }) {
  const m = REQUEST_STATUS[status] ?? { label: status, tone: "neutral" as const, hint: "" };
  return <StatusChip label={m.label} tone={m.tone} title={m.hint} testId="request-status-chip" />;
}

export function TriggerChip({ trigger }: { trigger: RequestTrigger }) {
  const m = TRIGGER[trigger] ?? { label: trigger, tone: "neutral" as const, hint: "" };
  return <StatusChip label={m.label} tone={m.tone} title={m.hint} testId="trigger-chip" />;
}

export function KindChip({ kind }: { kind: NotificationKind }) {
  const m = KIND[kind] ?? { label: kind, tone: "neutral" as const };
  return <StatusChip label={m.label} tone={m.tone} testId="kind-chip" />;
}

/** Email delivery status. PENDING / DISPATCHING pulse; SIMULATED / FAILED explain why on hover. */
export function NotificationStatusChip({ status, reason }: { status: NotificationStatus; reason?: string | null }) {
  const m = NOTIFICATION_STATUS[status] ?? { label: status, tone: "neutral" as const, hint: "" };
  const title = reason ? `${m.hint} — ${reason}` : m.hint;
  return <StatusChip label={m.label} tone={m.tone} title={title} pulse={!!m.live} testId="notification-status-chip" />;
}

export function ChannelBadge({ channel }: { channel: NotificationChannel }) {
  const m = CHANNEL[channel] ?? { label: channel, tone: "neutral" as const, hint: "" };
  return (
    <span title={m.hint} data-testid="channel-badge" data-channel={channel}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-px text-ui-2xs font-semibold ${TONE_CLASS[m.tone]}`}>
      {m.label}
    </span>
  );
}

export function RequestRefChip({ request }: { request: Ref }) {
  const m = REQUEST_STATUS[request.status] ?? { label: request.status, tone: "neutral" as const };
  return (
    <Link to={`/replenishment?focus=${encodeURIComponent(request.request_no)}`} data-testid="request-ref"
      title={`${request.request_no} · ${m.label}`}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px font-mono text-ui-2xs font-semibold hover:underline ${TONE_CLASS[m.tone]}`}>
      {request.request_no} · {m.label}
    </Link>
  );
}

export function AlertRefChip({ alert }: { alert: AlertRef }) {
  const m = SEVERITY[alert.severity] ?? { label: alert.severity, tone: "neutral" as const };
  return (
    <Link to={`/alerts?focus=${encodeURIComponent(alert.alert_no)}`} data-testid="alert-ref"
      title={`${alert.alert_no} · ${m.label} · ${ALERT_STATUS[alert.status]?.label ?? alert.status}`}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px font-mono text-ui-2xs font-semibold hover:underline ${TONE_CLASS[m.tone]}`}>
      {alert.alert_no}
    </Link>
  );
}

export function Person({ person, fallback = "Unassigned" }: { person: PersonRef | null | undefined; fallback?: string }) {
  if (!person) return <span className="text-muted-foreground">{fallback}</span>;
  return (
    <span className="block min-w-0" title={`${person.full_name} · ${person.title} · ${person.email}`}>
      <span className="block truncate font-medium">{person.full_name}</span>
      <span className="block truncate text-ui-2xs text-muted-foreground">{person.title}</span>
    </span>
  );
}

/** One chip per email an alert produced: status + who it went to. */
export function DeliveryChips({ notifications }: { notifications: NotificationRef[] }) {
  if (!notifications.length) return <span className="text-ui-2xs text-muted-foreground">No email yet</span>;
  return (
    <span className="flex flex-wrap gap-1.5" data-testid="delivery-chips">
      {notifications.map((n) => {
        const m = NOTIFICATION_STATUS[n.status] ?? { label: n.status, tone: "neutral" as const, hint: "" };
        const redirected = !!n.delivered_to && n.delivered_to.toLowerCase() !== n.intended_recipient.toLowerCase();
        const to = n.delivered_to ?? n.intended_recipient;
        return (
          <Tooltip key={n.notification_id} width={300} content={
            <span className="block space-y-1">
              <span className="block font-semibold">{KIND[n.kind]?.label ?? n.kind} · {m.label}</span>
              <span className="block text-muted-foreground">{m.hint}</span>
              <span className="block font-mono">meant for {n.intended_recipient}</span>
              {n.delivered_to && <span className="block font-mono">delivered to {n.delivered_to}{redirected ? " (redirected)" : ""}</span>}
            </span>
          }>
            <Link to="/notifications" tabIndex={0} data-testid="delivery-chip" data-status={n.status}
              className={`inline-flex max-w-[16rem] items-center gap-1 truncate rounded-full border px-2 py-px text-ui-2xs font-semibold ${TONE_CLASS[m.tone]} ${m.live ? "pulse-soft" : ""}`}>
              <Mail size={11} className="shrink-0" />
              <span className="uppercase tracking-wide">{m.label}</span>
              <span className="truncate font-mono font-normal normal-case">{to}</span>
            </Link>
          </Tooltip>
        );
      })}
    </span>
  );
}
