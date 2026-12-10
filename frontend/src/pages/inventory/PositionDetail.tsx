import { ArrowLeft, Boxes, History, LineChart, Route as RouteIcon, ShoppingCart, SlidersHorizontal, Truck } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Bar, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis,
} from "recharts";
import {
  AlertStatusChip, AXIS, Button, Card, DataTable, EmptyState, ErrorState, GaugeLegend, GRID, PageHeader, Person, RequestRefChip,
  RequestStatusChip, SeverityChip, SkeletonCard, SkeletonTiles, StockChip, StockGauge, TOOLTIP, TriggerChip,
} from "../../components";
import type { Column } from "../../components";
import { useApi } from "../../hooks/useApi";
import { ago, cover, date, dateTime, money, num, qty, shortDate } from "../../lib/format";
import { MODE, MOVEMENT, RESPONSIBILITY } from "../../lib/status";
import type { Movement, PositionDetail as Detail } from "../../lib/types";
import { MovementForm, ThresholdForm } from "./PositionForms";

export default function PositionDetail() {
  const { siteId = "", materialId = "" } = useParams();
  const navigate = useNavigate();
  const res = useApi<Detail>(`/positions/${encodeURIComponent(siteId)}/${encodeURIComponent(materialId)}`);
  const d = res.data;

  if (res.error && !d) {
    const notFound = res.error.status === 404;
    return (
      <div data-testid="position-detail">
        <PageHeader title={notFound ? "Position not found" : "Position"} icon={<Boxes size={18} />} why={`${siteId} × ${materialId}`} />
        {notFound
          ? <EmptyState title="This position does not exist" message={<>No material <span className="font-mono">{materialId}</span> is stocked at site <span className="font-mono">{siteId}</span>.</>}
              action={<Link to="/inventory" className="mt-1 text-ui-sm font-semibold text-primary hover:underline">Back to on-hand inventory</Link>} />
          : <ErrorState title="The position could not load" error={res.error} onRetry={res.refetch} />}
      </div>
    );
  }
  if (!d || !d.position) {
    return (
      <div className="space-y-4" data-testid="position-detail" role="status" aria-label="Loading data…">
        <SkeletonTiles count={4} />
        <div className="grid gap-4 lg:grid-cols-2"><SkeletonCard lines={8} /><SkeletonCard lines={8} /></div>
      </div>
    );
  }

  const p = d.position;
  const raise = `/replenishment/new?site_id=${encodeURIComponent(p.site_id)}&material_id=${encodeURIComponent(p.material_id)}${p.open_alert ? `&alert_id=${encodeURIComponent(p.open_alert.alert_id)}` : ""}`;
  const chart = d.history.map((h) => ({ ...h, issued_neg: -Math.abs(h.issued) }));

  const kpi: [string, string, string?][] = [
    ["Usable", qty(p.usable, p.uom), "on hand − allocated"],
    ["On hand", qty(p.on_hand, p.uom)],
    ["Allocated", qty(p.allocated, p.uom), "reserved for released work orders"],
    ["Quarantine", qty(p.quarantine, p.uom), "QC hold — not usable"],
    ["On order", qty(p.on_order, p.uom), "ordered, not yet received"],
    ["ADU", qty(p.adu, p.uom), "average daily usage, last 28 days"],
    ["Days of cover", cover(p.days_of_cover), `lead time ${p.lead_time_days} d`],
    ["Projected stockout", date(p.projected_stockout_date), p.stockout_before_receipt ? "before a replenishment can arrive" : undefined],
    ["Recommended", p.recommended_qty ? qty(p.recommended_qty, p.uom) : "—", p.recommended_qty ? money(p.recommended_qty * p.unit_cost) : "no reorder needed"],
    ["Value on hand", money(p.value_on_hand), `${money(p.unit_cost)} / ${p.uom}`],
  ];

  const mvCols: Column<Movement>[] = [
    { key: "created_at", header: "When", render: (m) => <span title={dateTime(m.created_at)} className="whitespace-nowrap text-ui-xs">{ago(m.created_at)}</span> },
    { key: "movement_type", header: "Movement", render: (m) => <span className="whitespace-nowrap text-ui-xs">{MOVEMENT[m.movement_type]?.label ?? m.movement_type}</span> },
    { key: "qty", header: "Qty", align: "right", mono: true, render: (m) => <span className={m.qty < 0 ? "text-destructive" : "text-success"}>{m.qty > 0 ? "+" : ""}{num(m.qty, m.qty % 1 ? 1 : 0)}</span> },
    { key: "on_hand_after", header: "On hand after", align: "right", mono: true, render: (m) => num(m.on_hand_after) },
    { key: "reference", header: "Reference", mono: true, render: (m) => m.reference ?? "—" },
    { key: "source", header: "Source", render: (m) => <span className="font-mono text-ui-2xs">{m.source}</span> },
    { key: "actor", header: "By", render: (m) => <span className="block max-w-[12rem] truncate text-ui-xs" title={m.note ?? undefined}>{m.actor}</span> },
  ];

  return (
    <div className="space-y-4" data-testid="position-detail">
      <button type="button" onClick={() => navigate(-1)} className="inline-flex items-center gap-1 text-ui-xs font-semibold text-muted-foreground hover:text-foreground">
        <ArrowLeft size={13} /> Back
      </button>
      <PageHeader title={`${p.sku} · ${p.description}`} icon={<Boxes size={18} />} meta={res} eyebrow={`${p.site_code} · ${p.site_name}`}
        why={`${p.category} · criticality ${p.criticality}${p.gmp_critical ? " · GMP-critical" : ""} · stored at ${p.storage_location} · ${MODE[p.replenishment_mode]?.label ?? p.replenishment_mode}`}
        actions={
          <span className="flex flex-wrap items-center gap-2">
            <StockChip status={p.status} />
            {p.open_request ? <RequestRefChip request={p.open_request} /> : (
              <Button variant="cta" onClick={() => navigate(raise)} icon={<ShoppingCart size={14} />} data-testid="raise-replenishment">Raise replenishment</Button>
            )}
          </span>
        } />

      <Card testId="position-kpis">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <StockGauge usable={p.usable} safety={p.safety_stock} reorder={p.reorder_point} max={p.max_level} status={p.status} uom={p.uom} width="min(100%, 520px)" />
          <div className="text-ui-xs text-muted-foreground">
            Safety <b className="num text-destructive">{qty(p.safety_stock, p.uom)}</b> · Reorder point <b className="num text-warning">{qty(p.reorder_point, p.uom)}</b> · Max <b className="num text-foreground">{qty(p.max_level, p.uom)}</b>
            <div className="mt-1"><GaugeLegend /></div>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {kpi.map(([label, value, hint]) => (
            <div key={label} className="rounded-lg border border-border/70 bg-background/30 px-3 py-2">
              <dt className="text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
              <dd className="num text-ui-lg font-medium">{value}</dd>
              {hint && <dd className={`text-ui-2xs ${label === "Projected stockout" && p.stockout_before_receipt ? "font-semibold text-destructive" : "text-muted-foreground"}`}>{hint}</dd>}
            </div>
          ))}
        </dl>
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="On hand — last 60 days" icon={<LineChart size={15} />} subtitle="End-of-day on hand against safety stock (red), reorder point (amber) and max (grey); bars are daily issues and receipts." testId="history-chart">
          {chart.length === 0 ? <EmptyState compact title="No history yet" message="Movements will draw the line." /> : (
            <div style={{ height: 300 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chart} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                  <CartesianGrid {...GRID} />
                  <XAxis dataKey="date" tickFormatter={(v) => shortDate(v)} minTickGap={24} {...AXIS} />
                  <YAxis {...AXIS} width={56} />
                  <RTooltip {...TOOLTIP} labelFormatter={(v) => date(String(v))} formatter={(v, n) => [num(Math.abs(Number(v))), n]} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <ReferenceLine y={p.max_level} stroke="hsl(var(--muted-foreground))" strokeDasharray="2 4" label={{ value: "max", fill: "hsl(var(--muted-foreground))", fontSize: 10, position: "insideTopRight" }} />
                  <ReferenceLine y={p.reorder_point} stroke="hsl(var(--warning))" strokeDasharray="6 4" label={{ value: "reorder point", fill: "hsl(var(--warning))", fontSize: 10, position: "insideTopRight" }} />
                  <ReferenceLine y={p.safety_stock} stroke="hsl(var(--destructive))" strokeDasharray="6 4" label={{ value: "safety stock", fill: "hsl(var(--destructive))", fontSize: 10, position: "insideBottomRight" }} />
                  <ReferenceLine y={0} stroke="hsl(var(--border))" />
                  <Bar dataKey="received" name="Received" fill="hsl(var(--success) / 0.55)" barSize={6} isAnimationActive={false} />
                  <Bar dataKey="issued_neg" name="Issued" fill="hsl(var(--info) / 0.45)" barSize={6} isAnimationActive={false} />
                  <Line type="monotone" dataKey="on_hand" name="On hand" stroke="hsl(var(--primary))" strokeWidth={2.2} dot={false} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
        <Card title="Who is responsible" icon={<RouteIcon size={15} />} subtitle={`Routing for ${p.site_code} · ${p.category}`} testId="position-routing">
          <dl className="space-y-3">
            {([["ALERT_OWNER", d.routing.alert_owner], ["APPROVER", d.routing.approver], ["ESCALATION", d.routing.escalation]] as const).map(([k, person]) => (
              <div key={k}>
                <dt className="text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground" title={RESPONSIBILITY[k].hint}>{RESPONSIBILITY[k].label}</dt>
                <dd className="text-ui-sm"><Person person={person} /></dd>
              </div>
            ))}
          </dl>
          <div className="mt-4 border-t border-border/70 pt-3 text-ui-xs">
            <div className="mb-1 flex items-center gap-1.5 font-semibold"><Truck size={13} className="text-primary" /> Supplier</div>
            {d.supplier ? <span className="text-muted-foreground"><b className="text-foreground">{d.supplier.name}</b> · {d.supplier.country} · lead time {d.supplier.lead_time_days} d</span>
              : <span className="text-muted-foreground">No default supplier</span>}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Edit thresholds" icon={<SlidersHorizontal size={15} />} subtitle="Saving re-assesses the position at once (may open or resolve an alert)." testId="threshold-card">
          <ThresholdForm position={p} onSaved={res.refetch} />
        </Card>
        <Card title="Simulate a movement" icon={<History size={15} />} subtitle="Stands in for an MES goods issue, ERP goods receipt or WMS cycle count." testId="movement-card">
          <MovementForm position={p} onPosted={() => res.refetch()} />
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Alerts" subtitle="Newest first" testId="position-alerts">
          {d.alerts.length === 0 ? <EmptyState compact title="No alerts for this position" /> : (
            <ul className="divide-y divide-border/60">
              {d.alerts.map((a) => (
                <li key={a.alert_id} className="flex flex-wrap items-center gap-2 py-2 text-ui-sm">
                  <Link to={`/alerts?focus=${encodeURIComponent(a.alert_no)}`} className="font-mono font-semibold text-primary hover:underline">{a.alert_no}</Link>
                  <SeverityChip severity={a.severity} /><AlertStatusChip status={a.status} />
                  <span className="text-ui-xs text-muted-foreground" title={dateTime(a.opened_at)}>opened {ago(a.opened_at)} at {qty(a.on_hand_at_open, a.uom)}</span>
                  {a.resolution && <span className="text-ui-xs text-muted-foreground">· {a.resolution}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Replenishment requests" subtitle="Newest first" testId="position-requests">
          {d.requests.length === 0 ? <EmptyState compact title="No requests for this position" /> : (
            <ul className="divide-y divide-border/60">
              {d.requests.map((r) => (
                <li key={r.request_id} className="flex flex-wrap items-center gap-2 py-2 text-ui-sm">
                  <Link to={`/replenishment?focus=${encodeURIComponent(r.request_no)}`} className="font-mono font-semibold text-primary hover:underline">{r.request_no}</Link>
                  <RequestStatusChip status={r.status} /><TriggerChip trigger={r.trigger} />
                  <span className="num text-ui-xs">{qty(r.qty, r.uom)}</span>
                  {r.po_number && <span className="font-mono text-ui-2xs text-muted-foreground">PO {r.po_number}</span>}
                  <span className="text-ui-xs text-muted-foreground" title={dateTime(r.created_at)}>{ago(r.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card title="Movements" subtitle="Newest first, last 40" testId="position-movements">
        <DataTable columns={mvCols} rows={d.movements} rowKey={(m) => m.movement_id} maxHeight={420} dense caption="Stock movements"
          empty={<EmptyState compact title="No movements yet" />} />
      </Card>
    </div>
  );
}
