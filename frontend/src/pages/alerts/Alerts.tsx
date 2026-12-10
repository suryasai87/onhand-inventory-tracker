import { motion } from "framer-motion";
import { Bell, CheckCheck, ShoppingCart } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertStatusChip, Button, DeliveryChips, EmptyState, ErrorState, PageHeader, Person, ReasonDialog, RequestRefChip, SeverityChip,
  SkeletonCard, Tabs,
} from "../../components";
import type { TabDef } from "../../components";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { api, isConflict } from "../../lib/api";
import { ago, cover, date, dateTime, qty } from "../../lib/format";
import type { Alert, AlertsResponse, AlertStatus } from "../../lib/types";

type TabKey = "OPEN" | "ACKNOWLEDGED" | "RESOLVED" | "all";
const TAB_KEYS: TabKey[] = ["OPEN", "ACKNOWLEDGED", "RESOLVED", "all"];

export default function Alerts() {
  const [params, setParams] = useSearchParams();
  const focus = params.get("focus");
  const fromUrl = params.get("status");
  const [tab, setTab] = useState<TabKey>(TAB_KEYS.includes(fromUrl as TabKey) ? (fromUrl as TabKey) : "OPEN");
  const res = useApi<AlertsResponse>(`/alerts?status=${tab}`, { pollMs: 15000 });
  const toast = useToast();
  const [ackFor, setAckFor] = useState<Alert | null>(null);
  const triedAll = useRef(false);
  const rows = res.data?.rows ?? [];
  const counts = res.data?.counts;

  // A deep link (/alerts?focus=AL-…) to an alert that is not on this tab switches to All once.
  useEffect(() => {
    if (!focus || !res.data || res.loading || triedAll.current) return;
    if (!rows.some((a) => a.alert_no === focus || a.alert_id === focus) && tab !== "all") {
      triedAll.current = true;
      setTab("all");
    }
  }, [focus, res.data, res.loading, rows, tab]);

  const changeTab = (t: TabKey) => {
    setTab(t);
    const next = new URLSearchParams(params);
    next.set("status", t);
    setParams(next, { replace: true });
  };

  const total = counts ? (counts.OPEN ?? 0) + (counts.ACKNOWLEDGED ?? 0) + (counts.RESOLVED ?? 0) : null;
  const tabs: TabDef<TabKey>[] = [
    { value: "OPEN", label: "Open", count: counts?.OPEN ?? null },
    { value: "ACKNOWLEDGED", label: "Acknowledged", count: counts?.ACKNOWLEDGED ?? null },
    { value: "RESOLVED", label: "Resolved", count: counts?.RESOLVED ?? null },
    { value: "all", label: "All", count: total },
  ];

  const acknowledge = async (note: string) => {
    if (!ackFor) return;
    try {
      await api.post<{ alert: Alert }>(`/alerts/${encodeURIComponent(ackFor.alert_id)}/acknowledge`, note ? { note } : {});
      toast.success(`${ackFor.alert_no} acknowledged`, "The escalation timer stops; the alert resolves when stock recovers.");
      setAckFor(null);
      res.refetch();
    } catch (e) {
      if (isConflict(e)) {
        toast.fromError(e, "Changed by someone else — refreshed");
        setAckFor(null);
        res.refetch();
        return;
      }
      throw e;
    }
  };

  return (
    <div data-testid="alerts-page">
      <PageHeader title="Alerts" icon={<Bell size={18} />} meta={res}
        why="One alert per breached position: who was emailed, whether the email went out, and the replenishment request that will close it." />
      <Tabs value={tab} tabs={tabs} onChange={changeTab} label="Alert status" />
      {res.error && !res.data ? (
        <ErrorState title="Alerts could not load" error={res.error} onRetry={res.refetch} />
      ) : !res.data ? (
        <div className="grid gap-3 lg:grid-cols-2"><SkeletonCard lines={5} /><SkeletonCard lines={5} /></div>
      ) : rows.length === 0 ? (
        tab === "OPEN"
          ? <EmptyState title="No open alerts" message="No breaches — every position is above its reorder point, or its alert has been acknowledged." />
          : <EmptyState title={`No ${tab === "all" ? "" : tab.toLowerCase() + " "}alerts`} message="Alerts open when a movement takes a position below its reorder point." />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2" data-testid="alert-list">
          {rows.map((a, i) => <AlertCard key={a.alert_id} a={a} i={i} focused={!!focus && (a.alert_no === focus || a.alert_id === focus)} onAck={() => setAckFor(a)} />)}
        </div>
      )}
      <ReasonDialog open={!!ackFor} title={`Acknowledge ${ackFor?.alert_no ?? ""}`} required={false} label="Note (optional)"
        subtitle={ackFor ? `${ackFor.sku} · ${ackFor.site_name}` : undefined}
        summary="Acknowledging tells the team you are on it and stops the escalation email. The alert stays open until the position recovers."
        confirmLabel="Acknowledge" onCancel={() => setAckFor(null)} onSubmit={acknowledge} testId="ack-dialog" />
    </div>
  );
}

function AlertCard({ a, i, focused, onAck }: { a: Alert; i: number; focused: boolean; onAck: () => void }) {
  const ref = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (focused && ref.current) {
      ref.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focused]);
  const below = a.reorder_point > 0 ? Math.round((a.on_hand_at_open / a.reorder_point) * 100) : null;
  return (
    <motion.article ref={ref} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: Math.min(i, 10) * 0.03 }}
      data-testid="alert-card" data-alert={a.alert_no} data-focused={focused ? "true" : "false"} aria-current={focused ? "true" : undefined}
      className={`glass rounded-xl p-4 ${focused ? "focus-flash outline-2 outline-offset-2 outline-primary" : ""} ${a.severity === "STOCKOUT" && a.status !== "RESOLVED" ? "border-db-lava/50" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-ui-md font-bold">{a.alert_no}</span>
            <SeverityChip severity={a.severity} />
            <AlertStatusChip status={a.status as AlertStatus} />
          </div>
          <Link to={`/inventory/${encodeURIComponent(a.site_id)}/${encodeURIComponent(a.material_id)}`} className="mt-1 block truncate text-ui-sm font-semibold hover:underline">
            <span className="font-mono">{a.sku}</span> · {a.description}
          </Link>
          <div className="text-ui-xs text-muted-foreground">{a.site_code} · {a.site_name} · {a.category}</div>
        </div>
        <div className="text-right text-ui-2xs text-muted-foreground" title={dateTime(a.opened_at)}>opened {ago(a.opened_at)}</div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-ui-xs sm:grid-cols-4">
        <div><dt className="text-muted-foreground">On hand at open</dt><dd className="num font-medium">{qty(a.on_hand_at_open, a.uom)}</dd></div>
        <div><dt className="text-muted-foreground">Reorder point</dt><dd className="num font-medium">{qty(a.reorder_point, a.uom)}{below !== null && <span className="text-muted-foreground"> · {below}%</span>}</dd></div>
        <div><dt className="text-muted-foreground">Usable now</dt><dd className="num font-medium">{qty(a.usable_now, a.uom)}</dd></div>
        <div><dt className="text-muted-foreground">Days of cover</dt><dd className="num font-medium">{cover(a.days_of_cover)}{a.projected_stockout_date && <span className="block text-ui-2xs text-muted-foreground">out {date(a.projected_stockout_date)}</span>}</dd></div>
      </dl>
      <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <div className="min-w-0 space-y-1.5">
          <div className="text-ui-xs"><span className="text-muted-foreground">Owner </span><span className="inline-block align-top"><Person person={a.owner} /></span></div>
          <div className="flex items-start gap-2 text-ui-xs"><span className="shrink-0 pt-0.5 text-muted-foreground">Email</span><DeliveryChips notifications={a.notifications} /></div>
          {a.acknowledged_by && <div className="text-ui-2xs text-muted-foreground">Acknowledged by {a.acknowledged_by} {ago(a.acknowledged_at)}{a.ack_note ? ` — “${a.ack_note}”` : ""}</div>}
          {a.resolution && <div className="text-ui-2xs text-success">Resolved {ago(a.resolved_at)} — {a.resolution}</div>}
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {a.request ? <RequestRefChip request={a.request} /> : a.status !== "RESOLVED" && (
            <Button size="sm" variant="cta" icon={<ShoppingCart size={12} />} data-testid="alert-raise"
              onClick={() => navigate(`/replenishment/new?alert_id=${encodeURIComponent(a.alert_id)}`)}>Raise replenishment</Button>
          )}
          {a.status === "OPEN" && <Button size="sm" icon={<CheckCheck size={12} />} onClick={onAck} data-testid="alert-ack">Acknowledge</Button>}
        </div>
      </div>
    </motion.article>
  );
}
