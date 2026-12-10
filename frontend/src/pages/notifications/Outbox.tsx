import { ExternalLink, Loader2, Mail, RotateCcw, Send } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Button, ChannelBadge, DataTable, EmptyState, ErrorState, KindChip, NotificationStatusChip, PageHeader, SELECT, SideDrawer, Skeleton,
  SkeletonCard, TONE_CLASS,
} from "../../components";
import type { Column } from "../../components";
import { useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { api } from "../../lib/api";
import { ago, dateTime, num } from "../../lib/format";
import { KIND, NOTIFICATION_STATUS } from "../../lib/status";
import type { Notification, NotificationDetail, NotificationKind, NotificationsResponse, NotificationStatus } from "../../lib/types";

export const OUTBOX_POLL_MS = 5000;
const STATUSES = Object.keys(NOTIFICATION_STATUS) as NotificationStatus[];
const KINDS = Object.keys(KIND) as NotificationKind[];

const redirected = (n: Pick<Notification, "delivered_to" | "intended_recipient">) =>
  !!n.delivered_to && n.delivered_to.toLowerCase() !== n.intended_recipient.toLowerCase();

export default function Outbox() {
  const { isAdmin, me } = useAppState();
  const toast = useToast();
  const [status, setStatus] = useState<"" | NotificationStatus>("");
  const [kind, setKind] = useState<"" | NotificationKind>("");
  const res = useApi<NotificationsResponse>("/notifications?limit=200", { pollMs: OUTBOX_POLL_MS });
  const [openId, setOpenId] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const all = res.data?.rows ?? [];
  const rows = all.filter((n) => (!status || n.status === status) && (!kind || n.kind === kind));
  const counts = res.data?.counts;

  const sendTest = async () => {
    setTesting(true);
    try {
      const r = await api.post<{ notification: Notification }>("/notifications/test", {});
      const n = r?.notification;
      toast.success("Test email queued", n ? `To ${n.delivered_to ?? n.intended_recipient} — watch its status change below.` : undefined);
      res.refetch();
    } catch (e) {
      toast.fromError(e, "Test email not queued");
    } finally {
      setTesting(false);
    }
  };
  const retry = async (n: Notification) => {
    setRetrying(n.notification_id);
    try {
      await api.post(`/notifications/${encodeURIComponent(n.notification_id)}/retry`, {});
      toast.success("Queued for another attempt", n.subject);
      res.refetch();
    } catch (e) {
      toast.fromError(e, "Retry failed");
    } finally {
      setRetrying(null);
    }
  };

  const cols = useMemo<Column<Notification>[]>(() => [
    { key: "created_at", header: "Created", render: (n) => <span className="whitespace-nowrap text-ui-xs" title={dateTime(n.created_at)}>{ago(n.created_at)}</span> },
    { key: "kind", header: "Kind", render: (n) => <KindChip kind={n.kind} /> },
    { key: "subject", header: "Subject", render: (n) => (
      <span className="block min-w-[14rem] max-w-[26rem]"><span className="block truncate font-medium" title={n.subject}>{n.subject}</span>
        {(n.alert_no || n.request_no) && <span className="font-mono text-ui-2xs text-muted-foreground">{[n.alert_no, n.request_no].filter(Boolean).join(" · ")}</span>}</span>) },
    { key: "intended_recipient", header: "Recipient", render: (n) => (
      <span className="block max-w-[18rem] text-ui-xs">
        <span className="block truncate">{n.intended_name ? <><b className="font-semibold">{n.intended_name}</b> · </> : null}<span className="font-mono">{n.intended_recipient}</span></span>
        {n.delivered_to && (redirected(n)
          ? <span className="block truncate text-ui-2xs text-muted-foreground" data-testid="redirected">→ <span className="font-mono">{n.delivered_to}</span> <span className={`ml-0.5 rounded border px-1 font-semibold ${TONE_CLASS.info}`}>redirected</span></span>
          : <span className="block text-ui-2xs text-muted-foreground">delivered to them</span>)}
      </span>) },
    { key: "status", header: "Status", render: (n) => <NotificationStatusChip status={n.status} reason={n.reason} />, sortValue: (n) => STATUSES.indexOf(n.status) },
    { key: "channel", header: "Channel", render: (n) => <ChannelBadge channel={n.channel} /> },
    { key: "reason", header: "Reason", render: (n) => <span className="block max-w-[16rem] truncate text-ui-xs text-muted-foreground" title={n.reason ?? undefined}>{n.reason ?? "—"}</span> },
    { key: "run_url", header: "Job run", sortable: false, render: (n) => n.run_url ? (
      <a href={n.run_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 font-mono text-ui-xs text-primary hover:underline" data-testid="run-link">
        {n.job_run_id ?? "run"} <ExternalLink size={11} aria-label="opens in a new tab" />
      </a>) : <span className="text-muted-foreground">—</span> },
    { key: "attempts", header: "Tries", align: "right", mono: true, render: (n) => num(n.attempts) },
    { key: "error", header: "Error", sortable: false, render: (n) => n.error
      ? <span className="block max-w-[14rem] truncate text-ui-xs text-destructive" title={n.error}>{n.error}</span>
      : <span className="text-muted-foreground">—</span> },
    ...(isAdmin ? [{ key: "actions", header: "", sortable: false, render: (n: Notification) => n.status === "FAILED" ? (
      <span onClick={(e) => e.stopPropagation()}>
        <Button size="sm" onClick={() => retry(n)} disabled={retrying === n.notification_id} data-testid="retry"
          icon={retrying === n.notification_id ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}>Retry</Button>
      </span>) : null } satisfies Column<Notification>] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [isAdmin, retrying]);

  return (
    <div data-testid="outbox-page">
      <PageHeader title="Email Outbox" icon={<Mail size={18} />} meta={res}
        why="Every email the app decided to send — who it was meant for, where it actually went, and whether the Databricks SQL alert delivered it. Statuses update live."
        actions={<Button variant="primary" onClick={sendTest} disabled={testing} data-testid="send-test"
          icon={testing ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}>Send test email to me</Button>} />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap gap-1.5" data-testid="outbox-counts" aria-label="Emails by status">
          {counts && STATUSES.map((s) => (
            <button key={s} type="button" onClick={() => setStatus((cur) => (cur === s ? "" : s))} aria-pressed={status === s}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-ui-xs font-semibold transition ${TONE_CLASS[NOTIFICATION_STATUS[s].tone]} ${status && status !== s ? "opacity-50" : ""}`}>
              {NOTIFICATION_STATUS[s].label}<span className="num">{counts[s] ?? 0}</span>
            </button>
          ))}
        </div>
        <label className="ml-auto">
          <span className="mb-1 block text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Status</span>
          <select name="status" value={status} onChange={(e) => setStatus(e.target.value as NotificationStatus | "")} className={`${SELECT} w-44`} data-testid="outbox-status">
            <option value="">Any status</option>
            {STATUSES.map((s) => <option key={s} value={s}>{NOTIFICATION_STATUS[s].label}</option>)}
          </select>
        </label>
        <label>
          <span className="mb-1 block text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Kind</span>
          <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as NotificationKind | "")} className={`${SELECT} w-48`} data-testid="outbox-kind">
            <option value="">Any kind</option>
            {KINDS.map((k) => <option key={k} value={k}>{KIND[k].label}</option>)}
          </select>
        </label>
      </div>
      {res.error && !res.data ? (
        <ErrorState title="The outbox could not load" error={res.error} onRetry={res.refetch} />
      ) : !res.data ? (
        <SkeletonCard lines={8} />
      ) : (
        <DataTable columns={cols} rows={rows} rowKey={(n) => n.notification_id} onRowClick={(n) => setOpenId(n.notification_id)} maxHeight="calc(100vh - 300px)"
          caption="Email outbox" testId="outbox-table"
          empty={all.length === 0
            ? <EmptyState title="No emails yet" message={<>Emails are queued when a position breaches or a request changes state. <Link to="/simulate" className="font-semibold text-primary hover:underline">Run a scenario</Link> or send yourself a test email.</>} />
            : <EmptyState title="No emails match these filters" />} />
      )}
      <EmailDrawer id={openId} onClose={() => setOpenId(null)} me={me?.email ?? null} />
    </div>
  );
}

function EmailDrawer({ id, onClose, me }: { id: string | null; onClose: () => void; me: string | null }) {
  const res = useApi<NotificationDetail>(id ? `/notifications/${encodeURIComponent(id)}` : null);
  const n = res.data?.notification;
  return (
    <SideDrawer open={!!id} onClose={onClose} width={760} testId="email-drawer"
      title={n ? n.subject : "Email"} subtitle={n ? <span className="flex flex-wrap items-center gap-1.5"><KindChip kind={n.kind} /><NotificationStatusChip status={n.status} reason={n.reason} /><ChannelBadge channel={n.channel} /></span> : undefined}>
      {res.error && !res.data ? <ErrorState compact title="This email could not load" error={res.error} onRetry={res.refetch} />
        : !res.data || !n ? <div className="space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-64 w-full" /></div> : (
        <div className="space-y-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-ui-xs">
            <dt className="text-muted-foreground">Meant for</dt><dd className="font-mono">{n.intended_name ? `${n.intended_name} · ` : ""}{n.intended_recipient}</dd>
            <dt className="text-muted-foreground">Delivered to</dt><dd className="font-mono">{n.delivered_to ?? "—"}{redirected(n) && <span className="ml-1.5 font-sans font-semibold text-info">redirected{me && n.delivered_to?.toLowerCase() === me.toLowerCase() ? " (you)" : ""}</span>}</dd>
            {n.reason && <><dt className="text-muted-foreground">Reason</dt><dd>{n.reason}</dd></>}
            <dt className="text-muted-foreground">Created</dt><dd>{dateTime(n.created_at)}</dd>
            {n.sent_at && <><dt className="text-muted-foreground">Sent</dt><dd>{dateTime(n.sent_at)}</dd></>}
            {n.run_url && <><dt className="text-muted-foreground">Job run</dt><dd><a href={n.run_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-primary hover:underline">{n.job_run_id ?? "open run"} <ExternalLink size={11} /></a></dd></>}
            {n.error && <><dt className="text-muted-foreground">Error</dt><dd className="text-destructive">{n.error}</dd></>}
          </dl>
          <div className="overflow-hidden rounded-lg border border-border bg-white">
            {/* Rendered email: sandboxed, no scripts, no same-origin access. Links may open in a new tab. */}
            <iframe title={`Email preview: ${n.subject}`} srcDoc={res.data.body_html} sandbox="allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer" className="h-[60vh] w-full" data-testid="email-preview" />
          </div>
          <p className="text-ui-2xs text-muted-foreground">The same rows the Databricks SQL alert sends — previewed from the Lakebase outbox.</p>
        </div>
      )}
    </SideDrawer>
  );
}
