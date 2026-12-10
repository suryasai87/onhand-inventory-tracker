import { motion } from "framer-motion";
import {
  AlertOctagon, ArrowRight, Bell, CircleDollarSign, ClipboardList, Factory, LayoutDashboard, Mail, PackageX, ShoppingCart, TrendingDown,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import {
  AlertRefChip, AXIS, Button, Card, ChannelBadge, DataTable, EmptyState, ErrorState, GaugeLegend, GRID, KpiTile, PageHeader,
  Person, RequestRefChip, SkeletonCard, SkeletonTiles, StockChip, StockGauge, TONE_BG, TONE_TEXT, TOOLTIP,
} from "../../components";
import type { Column } from "../../components";
import { useApi } from "../../hooks/useApi";
import { ago, cover, date, dateTime, money, num } from "../../lib/format";
import { DELIVERY_MODE, EVENT_TONE, STOCK_ORDER, STOCK_STATUS } from "../../lib/status";
import type { ActivityEvent, DispatchStatus, Overview, Position, SiteHealth } from "../../lib/types";

export const OVERVIEW_POLL_MS = 5000;

const raiseLink = (p: Pick<Position, "site_id" | "material_id">) =>
  `/replenishment/new?site_id=${encodeURIComponent(p.site_id)}&material_id=${encodeURIComponent(p.material_id)}`;
const positionLink = (p: Pick<Position, "site_id" | "material_id">) =>
  `/inventory/${encodeURIComponent(p.site_id)}/${encodeURIComponent(p.material_id)}`;

export default function ControlTower() {
  const ov = useApi<Overview>("/overview", { pollMs: OVERVIEW_POLL_MS });
  const d = ov.data;
  return (
    <div data-testid="control-tower">
      <PageHeader title="Control Tower" icon={<LayoutDashboard size={18} />} meta={ov}
        why="Every site × material position across the network, assessed against its safety stock and reorder point — who has been emailed, and which replenishment requests are moving."
        actions={<Link to="/simulate" className="text-ui-xs font-semibold text-primary hover:underline">Consume material in the simulator →</Link>} />
      {ov.error && !d ? (
        <ErrorState title="The control tower could not load" error={ov.error} onRetry={ov.refetch} />
      ) : !d ? (
        <div className="space-y-4" role="status" aria-label="Loading data…">
          <SkeletonTiles count={8} />
          <div className="grid gap-4 lg:grid-cols-3"><SkeletonCard lines={5} /><SkeletonCard lines={5} /><SkeletonCard lines={5} /></div>
        </div>
      ) : (
        <div className="space-y-5">
          <DispatchStrip dispatch={d.dispatch} />
          <Kpis o={d} />
          <Sites sites={d.sites} />
          <HotList rows={d.hot_list} />
          <div className="grid gap-4 xl:grid-cols-3">
            <ByCategory rows={d.by_category} />
            <div className="xl:col-span-2"><Activity events={d.activity} /></div>
          </div>
        </div>
      )}
    </div>
  );
}

function Kpis({ o }: { o: Overview }) {
  const k = o.kpis;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="kpis">
      <KpiTile label="Below threshold" value={num(k.below_threshold)} icon={<TrendingDown size={14} />} tone={k.below_threshold ? "warning" : "success"}
        hint={`of ${num(k.positions)} positions at ${num(k.sites)} sites`} to="/inventory?status=breached" testId="kpi-below"
        definition="Positions whose usable stock (on hand − allocated) is at or below the reorder point: LOW + CRITICAL + STOCKOUT." />
      <KpiTile label="Critical" value={num(k.critical)} icon={<AlertOctagon size={14} />} tone={k.critical ? "danger" : "default"}
        hint="below safety stock, incl. stockouts" to="/inventory?status=CRITICAL" testId="kpi-critical"
        definition="Usable stock below safety stock (CRITICAL) or none at all (STOCKOUT)." />
      <KpiTile label="Stockouts" value={num(k.stockouts)} icon={<PackageX size={14} />} tone={k.stockouts ? "lava" : "default"}
        hint="no usable stock" to="/inventory?status=STOCKOUT" testId="kpi-stockouts" />
      <KpiTile label="Value at risk" value={money(k.value_at_risk)} icon={<CircleDollarSign size={14} />} tone={k.value_at_risk ? "warning" : "default"}
        hint={`${money(k.value_on_hand)} on hand network-wide`} testId="kpi-var"
        definition="Recommended reorder quantity × unit cost over every breached position." />
      <KpiTile label="Open alerts" value={num(k.open_alerts)} icon={<Bell size={14} />} tone={k.open_alerts ? "danger" : "default"} hint="open + acknowledged" to="/alerts" testId="kpi-alerts" />
      <KpiTile label="Awaiting approval" value={num(k.awaiting_approval)} icon={<ClipboardList size={14} />} tone={k.awaiting_approval ? "warning" : "default"}
        hint="submitted replenishment requests" to="/replenishment?status=SUBMITTED" testId="kpi-approval" />
      <KpiTile label="Open requests" value={num(k.open_requests)} icon={<ShoppingCart size={14} />} hint="draft + submitted + ordered" to="/replenishment" testId="kpi-requests" />
      <KpiTile label="Emails sent · 24 h" value={num(k.emails_sent_24h)} icon={<Mail size={14} />} to="/notifications" testId="kpi-emails"
        hint={`${num(k.emails_simulated_24h)} simulated · ${num(k.emails_pending)} pending`}
        definition="Delivered by the Databricks SQL alert in the last 24 hours. Simulated = recorded in the outbox only; pending = waiting for the dispatcher." />
    </div>
  );
}

function DispatchStrip({ dispatch }: { dispatch: DispatchStatus }) {
  const ready = dispatch.ready;
  return (
    <div className="glass flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-4 py-2.5 text-ui-xs" data-testid="dispatch-strip" data-ready={ready ? "true" : "false"}>
      <span className="inline-flex items-center gap-1.5 font-semibold">
        <span className={`h-2 w-2 rounded-full ${ready ? "bg-success" : "bg-warning"} ${dispatch.pending ? "pulse-soft" : ""}`} aria-hidden />
        Email delivery {ready ? "ready" : "not ready"}
      </span>
      <span className="text-muted-foreground">Mode <b className="text-foreground" title={DELIVERY_MODE[dispatch.mode]?.hint}>{DELIVERY_MODE[dispatch.mode]?.label ?? dispatch.mode}</b>
        {dispatch.mode === "redirect" && dispatch.redirect_to && <> → <span className="font-mono text-foreground">{dispatch.redirect_to}</span></>}</span>
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">Channel <ChannelBadge channel={dispatch.channel} /></span>
      <span className="text-muted-foreground"><b className="num text-foreground">{num(dispatch.pending)}</b> pending · <b className="num text-foreground">{num(dispatch.sent_24h)}</b> sent · <b className="num text-foreground">{num(dispatch.simulated_24h)}</b> simulated · <b className={`num ${dispatch.failed_24h ? "text-destructive" : "text-foreground"}`}>{num(dispatch.failed_24h)}</b> failed (24 h)</span>
      {dispatch.last_dispatch_at && <span className="text-muted-foreground" title={dateTime(dispatch.last_dispatch_at)}>last dispatch {ago(dispatch.last_dispatch_at)}</span>}
      {dispatch.last_error && <span className="max-w-[36rem] truncate font-medium text-destructive" title={dispatch.last_error} data-testid="dispatch-error">Last error: {dispatch.last_error}</span>}
      <Link to="/notifications" className="ml-auto inline-flex items-center gap-1 font-semibold text-primary hover:underline">Email outbox <ArrowRight size={12} /></Link>
    </div>
  );
}

function HealthRing({ pct }: { pct: number }) {
  const r = 22, c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, pct));
  const tone = v >= 90 ? "hsl(var(--success))" : v >= 75 ? "hsl(var(--warning))" : "hsl(var(--destructive))";
  return (
    <svg width={56} height={56} viewBox="0 0 56 56" role="img" aria-label={`Site health ${Math.round(v)}%`} className="shrink-0">
      <circle cx={28} cy={28} r={r} fill="none" stroke="hsl(var(--muted))" strokeWidth={6} />
      <motion.circle cx={28} cy={28} r={r} fill="none" stroke={tone} strokeWidth={6} strokeLinecap="round" transform="rotate(-90 28 28)"
        strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - v / 100) }} transition={{ duration: 0.7, ease: "easeOut" }} />
      <text x={28} y={32} textAnchor="middle" className="num" fontSize={12} fontWeight={600} fill="hsl(var(--foreground))">{Math.round(v)}%</text>
    </svg>
  );
}

function StatusBar({ counts, total }: { counts: SiteHealth["counts"]; total: number }) {
  const t = Math.max(1, total);
  return (
    <div>
      <div className="flex h-2 overflow-hidden rounded-full bg-muted" role="img"
        aria-label={STOCK_ORDER.map((s) => `${STOCK_STATUS[s].label} ${counts?.[s] ?? 0}`).join(", ")}>
        {STOCK_ORDER.map((s) => (counts?.[s] ?? 0) > 0 && (
          <span key={s} className={TONE_BG[STOCK_STATUS[s].tone]} style={{ width: `${((counts?.[s] ?? 0) / t) * 100}%` }} title={`${STOCK_STATUS[s].label}: ${counts?.[s] ?? 0}`} />
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-ui-2xs">
        {STOCK_ORDER.filter((s) => (counts?.[s] ?? 0) > 0).map((s) => (
          <span key={s} className={TONE_TEXT[STOCK_STATUS[s].tone]}><b className="num">{counts[s]}</b> {STOCK_STATUS[s].label.toLowerCase()}</span>
        ))}
      </div>
    </div>
  );
}

function Sites({ sites }: { sites: SiteHealth[] }) {
  const navigate = useNavigate();
  if (!sites.length) return <EmptyState title="No sites yet" message="The network has no manufacturing sites — seed the demo data from Routing & Settings." />;
  return (
    <section aria-label="Sites" data-testid="site-cards">
      <h2 className="mb-2 flex items-center gap-2 text-ui-md font-bold"><Factory size={15} className="text-primary" /> Sites</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 min-[1900px]:grid-cols-6">
        {sites.map((s, i) => (
          <motion.button key={s.site_id} type="button" data-testid="site-card" data-site={s.site_id}
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: i * 0.04 }}
            onClick={() => navigate(`/inventory?site_id=${encodeURIComponent(s.site_id)}`)}
            className="glass card-hover flex min-w-0 flex-col gap-3 rounded-xl p-3.5 text-left">
            <div className="flex items-start gap-3">
              <HealthRing pct={s.health_pct} />
              <div className="min-w-0">
                <div className="truncate text-ui-md font-bold leading-tight">{s.name}</div>
                <div className="truncate text-ui-2xs text-muted-foreground"><span className="font-mono">{s.site_code}</span> · {s.site_type}</div>
                <div className="truncate text-ui-2xs text-muted-foreground">{s.city}, {s.country}</div>
              </div>
            </div>
            <StatusBar counts={s.counts} total={s.positions} />
            <div className="flex items-center justify-between gap-2 text-ui-2xs text-muted-foreground">
              <span><b className={`num ${s.open_alerts ? "text-destructive" : "text-foreground"}`}>{s.open_alerts}</b> alerts · <b className="num text-foreground">{s.open_requests}</b> requests</span>
              <span className="num" title="Value on hand">{money(s.value_on_hand)}</span>
            </div>
            <div className="truncate border-t border-border/70 pt-2 text-ui-2xs text-muted-foreground">
              Owner: <span className="font-medium text-foreground">{s.owner?.full_name ?? "unassigned"}</span>
            </div>
          </motion.button>
        ))}
      </div>
    </section>
  );
}

function HotList({ rows }: { rows: Position[] }) {
  const navigate = useNavigate();
  const cols: Column<Position>[] = [
    { key: "status", header: "Status", render: (r) => <StockChip status={r.status} />, sortValue: (r) => STOCK_ORDER.indexOf(r.status) },
    { key: "sku", header: "Material", render: (r) => (
      <span className="block min-w-[12rem]"><span className="font-mono text-ui-xs">{r.sku}</span><span className="block truncate text-ui-xs text-muted-foreground">{r.description}</span></span>) },
    { key: "site_code", header: "Site", render: (r) => <span title={r.site_name} className="font-mono text-ui-xs">{r.site_code}</span> },
    { key: "usable", header: "Usable vs reorder point", sortValue: (r) => r.pct_of_reorder_point ?? 0,
      render: (r) => <StockGauge usable={r.usable} safety={r.safety_stock} reorder={r.reorder_point} max={r.max_level} status={r.status} uom={r.uom} width={170} /> },
    { key: "days_of_cover", header: "Cover", align: "right", mono: true, render: (r) => cover(r.days_of_cover) },
    { key: "projected_stockout_date", header: "Projected stockout", mono: true, render: (r) => (
      <span className={r.stockout_before_receipt ? "font-semibold text-destructive" : ""} title={r.stockout_before_receipt ? "Runs out before a replenishment can arrive" : undefined}>{date(r.projected_stockout_date)}</span>) },
    { key: "owner", header: "Owner", sortable: false, render: (r) => <Person person={r.owner} /> },
    { key: "open_request", header: "Request", sortable: false, render: (r) => (
      <span className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
        {r.open_alert && <AlertRefChip alert={r.open_alert} />}
        {r.open_request ? <RequestRefChip request={r.open_request} /> : (
          <Button size="sm" variant="cta" onClick={() => navigate(raiseLink(r))} data-testid="raise-from-hotlist" icon={<ShoppingCart size={12} />}>Raise replenishment</Button>
        )}
      </span>) },
  ];
  return (
    <Card title="Hot list" icon={<AlertOctagon size={15} />} subtitle="The breached positions that need attention first — by severity, then days of cover." testId="hot-list"
      actions={<GaugeLegend />}>
      <DataTable columns={cols} rows={rows} rowKey={(r) => `${r.site_id}:${r.material_id}`} onRowClick={(r) => navigate(positionLink(r))} maxHeight={520} caption="Breached positions"
        empty={<EmptyState compact title="No breaches — every position is above its reorder point" message="New alerts appear here the moment a movement takes a position below its reorder point." />} />
    </Card>
  );
}

function ByCategory({ rows }: { rows: Overview["by_category"] }) {
  const data = rows.map((r) => ({ category: r.category, ok: Math.max(0, r.positions - r.below_threshold), below: r.below_threshold }));
  return (
    <Card title="By category" icon={<ClipboardList size={15} />} subtitle="Positions below threshold per material category." testId="by-category">
      {data.length === 0 ? <EmptyState compact title="No categories" /> : (
        <div style={{ height: Math.max(220, data.length * 44) }} data-testid="by-category-chart">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} layout="vertical" margin={{ top: 4, right: 12, bottom: 4, left: 8 }}>
              <CartesianGrid {...GRID} horizontal={false} vertical />
              <XAxis type="number" allowDecimals={false} {...AXIS} />
              <YAxis type="category" dataKey="category" width={128} {...AXIS} tick={{ ...AXIS.tick, fontFamily: "inherit" }} />
              <RTooltip {...TOOLTIP} cursor={{ fill: "hsl(var(--muted) / 0.5)" }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="below" name="Below threshold" stackId="a" fill="hsl(var(--warning))" radius={[0, 0, 0, 0]} isAnimationActive={false} />
              <Bar dataKey="ok" name="OK / overstock" stackId="a" fill="hsl(var(--primary) / 0.55)" radius={[0, 4, 4, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      <ul className="mt-2 space-y-1 text-ui-xs" aria-label="Category breakdown">
        {rows.map((r) => (
          <li key={r.category} className="flex justify-between gap-2"><span className="truncate">{r.category}</span>
            <span className="num text-muted-foreground"><b className={r.below_threshold ? "text-warning" : "text-foreground"}>{r.below_threshold}</b> / {r.positions}</span></li>
        ))}
      </ul>
    </Card>
  );
}

function eventLink(e: ActivityEvent): string | null {
  if (e.entity === "alert") return "/alerts";
  if (e.entity === "request") return "/replenishment";
  if (e.entity === "notification") return "/notifications";
  if (e.site_id && e.material_id) return positionLink({ site_id: e.site_id, material_id: e.material_id });
  return null;
}

function Activity({ events }: { events: ActivityEvent[] }) {
  return (
    <Card title="Activity" icon={<Bell size={15} />} subtitle="The latest events across the network — movements, alerts, emails and requests." testId="activity">
      {events.length === 0 ? <EmptyState compact title="No activity yet" message="Run a scenario in the plant-floor simulator to see events stream in." /> : (
        <ul className="max-h-[520px] divide-y divide-border/60 overflow-y-auto pr-1" data-testid="activity-feed">
          {events.map((e, i) => {
            const to = eventLink(e);
            const tone = EVENT_TONE[e.severity] ?? "info";
            const body = (
              <>
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE_BG[tone]}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className={`block text-ui-sm font-semibold leading-snug ${e.severity === "danger" ? "text-destructive" : ""}`}>{e.title}</span>
                  {e.detail && <span className="block truncate text-ui-xs text-muted-foreground">{e.detail}</span>}
                </span>
                <span className="shrink-0 text-right text-ui-2xs text-muted-foreground" title={dateTime(e.at)}>
                  {ago(e.at)}{e.actor && <span className="block max-w-[14rem] truncate">{e.actor}</span>}
                </span>
              </>
            );
            return (
              <li key={`${e.at}-${i}`} data-testid="activity-event" data-severity={e.severity}>
                {to ? <Link to={to} className="flex items-start gap-3 rounded-md px-1 py-2 hover:bg-accent/50">{body}</Link>
                  : <div className="flex items-start gap-3 px-1 py-2">{body}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
