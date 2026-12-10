import { motion } from "framer-motion";
import { Ban, Check, PackageCheck, Plus, Send, ShoppingCart, X } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Button, Card, EmptyState, ErrorState, EventTimeline, Modal, PageHeader, ReasonDialog, RequestStatusChip, SkeletonCard, Tabs, TextInput,
  Tooltip, TriggerChip,
} from "../../components";
import type { TabDef } from "../../components";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { api, ApiError, isConflict } from "../../lib/api";
import { ago, date, dateTime, money, qty } from "../../lib/format";
import type { ActivityEvent, ReplenishmentRequest, RequestsResponse, RequestStatus, WriteResult } from "../../lib/types";

type TabKey = "board" | "DRAFT" | "SUBMITTED" | "ORDERED" | "RECEIVED" | "closed";
const TAB_KEYS: TabKey[] = ["board", "DRAFT", "SUBMITTED", "ORDERED", "RECEIVED", "closed"];
const COLUMNS: { key: TabKey; title: string; statuses: RequestStatus[] }[] = [
  { key: "DRAFT", title: "Draft", statuses: ["DRAFT"] },
  { key: "SUBMITTED", title: "Submitted", statuses: ["SUBMITTED"] },
  { key: "ORDERED", title: "Ordered", statuses: ["ORDERED"] },
  { key: "RECEIVED", title: "Received", statuses: ["RECEIVED"] },
  { key: "closed", title: "Closed", statuses: ["REJECTED", "CANCELLED"] },
];
export const APPROVER_ONLY = "Only the site approver or an admin";
/** Finished columns on the board show the newest BOARD_CAP cards (the tab lists all). */
const BOARD_CAP = 8;
const FINISHED: TabKey[] = ["RECEIVED", "closed"];
export const CONFLICT_TITLE = "Changed by someone else — refreshed";

type Action = "submit" | "approve" | "reject" | "cancel" | "receive";
type Pending = { action: Exclude<Action, "submit">; r: ReplenishmentRequest } | null;
type ActionResult = { request?: ReplenishmentRequest; events?: ActivityEvent[] } & Partial<WriteResult>;

const DONE: Record<Action, string> = {
  submit: "submitted for approval", approve: "approved — purchase order issued", reject: "rejected", cancel: "cancelled", receive: "received — goods receipt posted",
};

export default function Replenishment() {
  const [params, setParams] = useSearchParams();
  const focus = params.get("focus");
  const fromUrl = params.get("status");
  const initialTab: TabKey = fromUrl && TAB_KEYS.includes(fromUrl as TabKey) ? (fromUrl as TabKey)
    : fromUrl === "REJECTED" || fromUrl === "CANCELLED" ? "closed" : "board";
  const [tab, setTab] = useState<TabKey>(initialTab);
  const res = useApi<RequestsResponse>("/requests?status=all", { pollMs: 15000 });
  const toast = useToast();
  const [pending, setPending] = useState<Pending>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [last, setLast] = useState<{ title: string; events: ActivityEvent[] } | null>(null);
  const rows = res.data?.rows ?? [];
  const counts = res.data?.counts;

  const changeTab = (t: TabKey) => {
    setTab(t);
    const next = new URLSearchParams(params);
    if (t === "board") next.delete("status"); else next.set("status", t);
    setParams(next, { replace: true });
  };

  const count = (ss: RequestStatus[]) => (counts ? ss.reduce((n, s) => n + (counts[s] ?? 0), 0) : null);
  const tabs: TabDef<TabKey>[] = [
    { value: "board", label: "Board", count: counts ? count(["DRAFT", "SUBMITTED", "ORDERED"]) : null },
    ...COLUMNS.map((c) => ({ value: c.key, label: c.title, count: count(c.statuses) })),
  ];

  /** Run a request action with the row's version. 409 → refreshed toast + refetch; other errors are thrown to the caller. */
  const run = async (r: ReplenishmentRequest, action: Action, extra: Record<string, unknown> = {}) => {
    setBusyId(r.request_id);
    try {
      const out = await api.post<ActionResult>(`/requests/${encodeURIComponent(r.request_id)}/${action}`, { version: r.version, ...extra });
      toast.success(`${r.request_no} ${DONE[action]}`, `${r.sku} · ${r.site_name}`);
      setLast({ title: `${r.request_no} ${DONE[action]}`, events: out?.events ?? [] });
      setPending(null);
      res.refetch();
    } catch (e) {
      if (isConflict(e)) {
        toast.error(CONFLICT_TITLE, (e as ApiError).detail);
        setPending(null);
        res.refetch();
        return;
      }
      throw e;
    } finally {
      setBusyId(null);
    }
  };
  const runOrToast = (r: ReplenishmentRequest, action: Action) => {
    run(r, action).catch((e) => toast.fromError(e, `${r.request_no} not ${action === "submit" ? "submitted" : "updated"}`));
  };

  const shown = tab === "board" ? null : rows.filter((r) => COLUMNS.find((c) => c.key === tab)!.statuses.includes(r.status));
  const cardProps = (r: ReplenishmentRequest) => ({
    r, focused: !!focus && (focus === r.request_no || focus === r.request_id), busy: busyId === r.request_id,
    onSubmit: () => runOrToast(r, "submit"),
    onAsk: (action: Exclude<Action, "submit">) => setPending({ action, r }),
  });

  return (
    <div data-testid="replenishment-page">
      <PageHeader title="Replenishment" icon={<ShoppingCart size={18} />} meta={res}
        why="Requests from breach to goods receipt: drafts waiting for the owner, submissions waiting for the site approver, purchase orders in flight and what has been received."
        actions={<Link to="/replenishment/new" className="inline-flex items-center gap-1.5 rounded-lg bg-db-lava px-3.5 py-2 text-ui-sm font-semibold text-white hover:bg-db-lava/90" data-testid="new-request"><Plus size={14} /> Raise replenishment</Link>} />
      {last && (
        <Card title={last.title} subtitle="What the app did" testId="last-action" className="mb-4"
          actions={<button type="button" onClick={() => setLast(null)} aria-label="Dismiss" className="rounded p-1 text-muted-foreground hover:bg-accent"><X size={14} /></button>}>
          <EventTimeline events={last.events} empty="Done — nothing else changed." />
        </Card>
      )}
      <Tabs value={tab} tabs={tabs} onChange={changeTab} label="Request status" />
      {res.error && !res.data ? (
        <ErrorState title="Requests could not load" error={res.error} onRetry={res.refetch} />
      ) : !res.data ? (
        <div className="grid gap-3 lg:grid-cols-4"><SkeletonCard lines={4} /><SkeletonCard lines={4} /><SkeletonCard lines={4} /><SkeletonCard lines={4} /></div>
      ) : shown === null ? (
        rows.length === 0 ? <EmptyState title="No replenishment requests yet" message="Requests appear when a breach drafts or submits one, or when someone raises one from an alert email." /> : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5" data-testid="request-board">
            {COLUMNS.map((c) => {
              const list = rows.filter((r) => c.statuses.includes(r.status));
              return (
                <section key={c.key} aria-label={c.title} data-testid={`board-col-${c.key}`} className="min-w-0 rounded-xl border border-border/70 bg-background/25 p-2">
                  <h2 className="mb-2 flex items-center justify-between px-1 text-ui-xs font-bold uppercase tracking-wide text-muted-foreground">
                    {c.title}<span className="num rounded-full bg-muted px-1.5 text-ui-2xs">{list.length}</span>
                  </h2>
                  <div className="space-y-2">
                    {list.length === 0 ? <p className="px-1 py-3 text-center text-ui-2xs text-muted-foreground">None</p>
                      : (FINISHED.includes(c.key) && list.length > BOARD_CAP ? list.slice(0, BOARD_CAP) : list).map((r) => <RequestCard key={r.request_id} {...cardProps(r)} />)}
                    {FINISHED.includes(c.key) && list.length > BOARD_CAP && (
                      <button type="button" onClick={() => changeTab(c.key)} data-testid={`board-more-${c.key}`}
                        className="w-full rounded-lg border border-dashed border-border px-2 py-2 text-ui-xs font-semibold text-primary hover:bg-accent/50">
                        Show all {list.length} {c.title.toLowerCase()}
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )
      ) : shown.length === 0 ? (
        <EmptyState title={`No ${(COLUMNS.find((c) => c.key === tab)?.title ?? "").toLowerCase()} requests`} message="Switch to the board to see every request." />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="request-list">
          {shown.map((r) => <RequestCard key={r.request_id} {...cardProps(r)} />)}
        </div>
      )}

      <ReasonDialog open={pending?.action === "approve"} title={`Approve ${pending?.r.request_no ?? ""}`} required={false} label="Note (optional)"
        summary={pending && <span>Approving issues a purchase order in ERP (simulated) for <b>{qty(pending.r.qty, pending.r.uom)}</b> of {pending.r.sku} — {money(pending.r.est_value)}. The requester is emailed.</span>}
        confirmLabel="Approve & issue PO" onCancel={() => setPending(null)} testId="approve-dialog"
        onSubmit={(note) => run(pending!.r, "approve", note ? { note } : {})} />
      <ReasonDialog open={pending?.action === "reject"} title={`Reject ${pending?.r.request_no ?? ""}`} label="Why (required)" danger
        summary="The requester is emailed with your note. The alert stays open." confirmLabel="Reject" onCancel={() => setPending(null)} testId="reject-dialog"
        onSubmit={(note) => run(pending!.r, "reject", { note })} />
      <ReasonDialog open={pending?.action === "cancel"} title={`Cancel ${pending?.r.request_no ?? ""}`} label="Why (required)" danger
        summary="Withdraws the request. The alert stays open, so a new request can be raised." confirmLabel="Cancel request" onCancel={() => setPending(null)} testId="cancel-dialog"
        onSubmit={(note) => run(pending!.r, "cancel", { note })} />
      <ReceiveDialog request={pending?.action === "receive" ? pending.r : null} onCancel={() => setPending(null)}
        onSubmit={(receivedQty) => run(pending!.r, "receive", receivedQty === null ? {} : { received_qty: receivedQty })} />
    </div>
  );
}

function RequestCard({ r, focused, busy, onSubmit, onAsk }: {
  r: ReplenishmentRequest; focused: boolean; busy: boolean; onSubmit: () => void; onAsk: (a: Exclude<Action, "submit">) => void;
}) {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (focused && ref.current) {
      ref.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focused]);
  const approveBtn = (variant: "primary" | "danger", action: "approve" | "reject", label: string, icon: ReactNode) => {
    const b = (
      <Button size="sm" variant={variant} disabled={!r.can_approve || busy} onClick={() => onAsk(action)} icon={icon}
        title={r.can_approve ? undefined : APPROVER_ONLY} aria-label={r.can_approve ? undefined : `${label} — ${APPROVER_ONLY}`} data-testid={`req-${action}`}>{label}</Button>
    );
    return r.can_approve ? b : <Tooltip content={APPROVER_ONLY} width={220}>{b}</Tooltip>;
  };
  return (
    <motion.article ref={ref} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut" }}
      data-testid="request-card" data-request={r.request_no} data-status={r.status} data-focused={focused ? "true" : "false"}
      className={`glass rounded-xl p-3 ${focused ? "focus-flash outline-2 outline-offset-2 outline-primary" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="font-mono text-ui-sm font-bold">{r.request_no}</span>
        <span className="flex gap-1"><RequestStatusChip status={r.status} /><TriggerChip trigger={r.trigger} /></span>
      </div>
      <Link to={`/inventory/${encodeURIComponent(r.site_id)}/${encodeURIComponent(r.material_id)}`} className="mt-1 block text-ui-sm font-semibold leading-snug hover:underline">
        <span className="font-mono">{r.sku}</span> · <span className="text-foreground/90">{r.description}</span>
      </Link>
      <div className="text-ui-2xs text-muted-foreground">{r.site_code} · {r.site_name}</div>
      <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-ui-xs">
        <div><dt className="text-muted-foreground">Quantity</dt><dd className="num font-medium">{qty(r.qty, r.uom)}</dd></div>
        <div><dt className="text-muted-foreground">Est. value</dt><dd className="num font-medium">{money(r.est_value)}</dd></div>
        {r.supplier && <div className="col-span-2"><dt className="sr-only">Supplier</dt><dd className="truncate text-muted-foreground">Supplier <span className="text-foreground">{r.supplier.name}</span></dd></div>}
        {r.need_by_date && <div><dt className="text-muted-foreground">Need by</dt><dd className="num">{date(r.need_by_date)}</dd></div>}
        {r.alert_no && <div><dt className="text-muted-foreground">Alert</dt><dd><Link className="font-mono text-primary hover:underline" to={`/alerts?focus=${encodeURIComponent(r.alert_no)}`}>{r.alert_no}</Link></dd></div>}
        {r.po_number && <div><dt className="text-muted-foreground">PO</dt><dd className="font-mono" data-testid="po-number">{r.po_number}</dd></div>}
        {r.expected_receipt_date && r.status === "ORDERED" && <div><dt className="text-muted-foreground">Expected</dt><dd className="num">{date(r.expected_receipt_date)}</dd></div>}
        {r.status === "RECEIVED" && <div><dt className="text-muted-foreground">Received</dt><dd className="num">{qty(r.received_qty, r.uom)}</dd></div>}
      </dl>
      <div className="mt-2 space-y-0.5 text-ui-2xs text-muted-foreground">
        <div className="truncate" title={dateTime(r.created_at)}>Requested by {r.requested_by} · {ago(r.created_at)}</div>
        <div className="truncate">Approver {r.approver ? <span className="text-foreground">{r.approver.full_name}</span> : "unassigned"}</div>
        {r.decided_by && <div className="truncate">{r.status === "REJECTED" ? "Rejected" : r.status === "CANCELLED" ? "Cancelled" : "Decided"} by {r.decided_by}{r.decision_note ? ` — “${r.decision_note}”` : ""}</div>}
      </div>
      {(r.status === "DRAFT" || r.status === "SUBMITTED" || r.status === "ORDERED") && (
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border/60 pt-2.5">
          {r.status === "DRAFT" && <Button size="sm" variant="primary" onClick={onSubmit} disabled={busy} icon={<Send size={12} />} data-testid="req-submit">Submit</Button>}
          {r.status === "SUBMITTED" && <>{approveBtn("primary", "approve", "Approve", <Check size={12} />)}{approveBtn("danger", "reject", "Reject", <X size={12} />)}</>}
          {r.status === "ORDERED" && <Button size="sm" variant="primary" onClick={() => onAsk("receive")} disabled={busy} icon={<PackageCheck size={12} />} data-testid="req-receive">Post goods receipt</Button>}
          {(r.status === "DRAFT" || r.status === "SUBMITTED") && <Button size="sm" variant="ghost" onClick={() => onAsk("cancel")} disabled={busy} icon={<Ban size={12} />} data-testid="req-cancel">Cancel</Button>}
        </div>
      )}
    </motion.article>
  );
}

function ReceiveDialog({ request, onCancel, onSubmit }: { request: ReplenishmentRequest | null; onCancel: () => void; onSubmit: (q: number | null) => Promise<void> }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (request) { setValue(String(request.qty)); setError(null); setBusy(false); }
  }, [request]);
  const n = Number(value);
  const invalid = value.trim() !== "" && (!Number.isFinite(n) || n <= 0);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!request || invalid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value.trim() === "" || n === request.qty ? null : n);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const summary = useMemo(() => request && `${request.request_no} · PO ${request.po_number ?? "—"} · ordered ${qty(request.qty, request.uom)}`, [request]);
  return (
    <Modal open={!!request} onClose={onCancel} title="Post goods receipt" subtitle={summary} busy={busy} testId="receive-dialog">
      <form onSubmit={submit} className="space-y-3">
        <p className="text-ui-sm text-muted-foreground">Simulates the ERP goods receipt: on hand rises by the received quantity, the position is re-assessed and its alert resolves when it recovers.</p>
        <TextInput label={`Received quantity (${request?.uom ?? ""})`} type="number" inputMode="decimal" step="any" min={0} value={value}
          onChange={(e) => setValue(e.target.value)} error={invalid ? "Quantity must be more than 0" : null} hint="Leave as ordered for a full receipt" data-testid="receive-qty" />
        {error && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || invalid} icon={<PackageCheck size={14} />} data-testid="receive-confirm">Post receipt</Button>
        </div>
      </form>
    </Modal>
  );
}
