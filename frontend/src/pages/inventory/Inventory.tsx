import { Boxes, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertRefChip, Card, DataTable, EmptyState, ErrorState, GaugeLegend, INPUT, PageHeader, Person, RequestRefChip, SELECT, SkeletonCard,
  StockChip, StockGauge,
} from "../../components";
import type { Column } from "../../components";
import { useApi, useDebounced } from "../../hooks/useApi";
import { withQuery } from "../../lib/api";
import { cover, num, qty } from "../../lib/format";
import { MODE, STOCK_ORDER, STOCK_STATUS } from "../../lib/status";
import type { Position, PositionsResponse, Site } from "../../lib/types";

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Any status" },
  { value: "breached", label: "Breached (low · critical · stockout)" },
  ...STOCK_ORDER.map((s) => ({ value: s, label: STOCK_STATUS[s].label })),
];

export default function Inventory() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const siteId = params.get("site_id") ?? "";
  const category = params.get("category") ?? "";
  const status = params.get("status") ?? "";
  const [q, setQ] = useState(params.get("q") ?? "");
  const dq = useDebounced(q.trim(), 300);

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  useEffect(() => {
    if ((params.get("q") ?? "") !== dq) set("q", dq);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dq]);

  const res = useApi<PositionsResponse>(withQuery("/positions", { site_id: siteId, category, status, q: dq }));
  const d = res.data;
  // filter options stay stable while a filtered list is on screen (keep the widest lists seen)
  const opts = useRef<{ sites: Site[]; categories: string[] }>({ sites: [], categories: [] });
  if (d?.sites && d.sites.length >= opts.current.sites.length) opts.current.sites = d.sites;
  if (d?.categories && d.categories.length >= opts.current.categories.length) opts.current.categories = d.categories;
  const { sites, categories } = opts.current;

  const filtered = !!(siteId || category || status || dq);
  const rows = d?.rows ?? [];
  const breached = rows.filter((r) => r.status === "LOW" || r.status === "CRITICAL" || r.status === "STOCKOUT").length;

  const cols = useMemo<Column<Position>[]>(() => [
    { key: "site_code", header: "Site", render: (r) => <span title={r.site_name}><span className="font-mono text-ui-xs">{r.site_code}</span><span className="block max-w-[10rem] truncate text-ui-2xs text-muted-foreground">{r.site_name}</span></span> },
    { key: "sku", header: "Material", render: (r) => (
      <span className="block min-w-[13rem] max-w-[20rem]"><span className="font-mono text-ui-xs">{r.sku}</span>{r.gmp_critical && <span className="ml-1.5 rounded bg-info/15 px-1 text-ui-2xs font-bold text-info" title="GMP-critical material">GMP</span>}
        <span className="block truncate text-ui-xs text-muted-foreground" title={r.description}>{r.description}</span></span>) },
    { key: "category", header: "Category", render: (r) => <span className="whitespace-nowrap text-ui-xs">{r.category}</span> },
    { key: "usable", header: "Stock", sortValue: (r) => r.pct_of_reorder_point ?? 0,
      render: (r) => <StockGauge usable={r.usable} safety={r.safety_stock} reorder={r.reorder_point} max={r.max_level} status={r.status} uom={r.uom} width={170} /> },
    { key: "on_hand", header: "On hand / alloc / QC", align: "right", sortValue: (r) => r.on_hand,
      render: (r) => <span className="whitespace-nowrap font-mono text-ui-xs" title={`On hand ${qty(r.on_hand, r.uom)} · allocated ${qty(r.allocated, r.uom)} · quarantine ${qty(r.quarantine, r.uom)}`}>{num(r.on_hand)} <span className="text-muted-foreground">/ {num(r.allocated)} / {num(r.quarantine)}</span></span> },
    { key: "on_order", header: "On order", align: "right", mono: true, render: (r) => (r.on_order ? qty(r.on_order, r.uom) : "—") },
    { key: "adu", header: "ADU", align: "right", mono: true, title: "Average daily usage, last 28 days", render: (r) => num(r.adu, r.adu < 10 ? 1 : 0) },
    { key: "days_of_cover", header: "Cover", align: "right", mono: true, render: (r) => (
      <span className={r.stockout_before_receipt ? "font-semibold text-destructive" : ""} title={r.stockout_before_receipt ? "Runs out before a replenishment can arrive" : undefined}>{cover(r.days_of_cover)}</span>) },
    { key: "status", header: "Status", render: (r) => <StockChip status={r.status} />, sortValue: (r) => STOCK_ORDER.indexOf(r.status) },
    { key: "replenishment_mode", header: "Mode", render: (r) => <span className="whitespace-nowrap text-ui-xs" title={MODE[r.replenishment_mode]?.hint}>{MODE[r.replenishment_mode]?.label ?? r.replenishment_mode}</span> },
    { key: "open_alert", header: "Alert / request", sortable: false, render: (r) => (
      <span className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
        {r.open_alert && <AlertRefChip alert={r.open_alert} />}
        {r.open_request && <RequestRefChip request={r.open_request} />}
        {!r.open_alert && !r.open_request && <span className="text-muted-foreground">—</span>}
      </span>) },
    { key: "owner", header: "Owner", sortable: false, render: (r) => <span className="block max-w-[11rem]"><Person person={r.owner} /></span> },
  ], []);

  return (
    <div data-testid="inventory-page">
      <PageHeader title="On-hand Inventory" icon={<Boxes size={18} />} meta={res}
        why="Every site × material position with its usable stock against safety stock, reorder point and max — click a row for its 60-day history, thresholds and movements." />
      <Card bodyClassName="!pt-4">
        <form className="mb-3 flex flex-wrap items-end gap-2.5" role="search" aria-label="Filter positions" onSubmit={(e) => e.preventDefault()}>
          <label className="min-w-[12rem] flex-1 basis-48">
            <span className="mb-1 block text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Site</span>
            <select name="site_id" value={siteId} onChange={(e) => set("site_id", e.target.value)} className={SELECT} data-testid="filter-site">
              <option value="">All sites</option>
              {sites.map((s) => <option key={s.site_id} value={s.site_id}>{s.site_code} · {s.name}</option>)}
            </select>
          </label>
          <label className="min-w-[11rem] flex-1 basis-44">
            <span className="mb-1 block text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Category</span>
            <select name="category" value={category} onChange={(e) => set("category", e.target.value)} className={SELECT} data-testid="filter-category">
              <option value="">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="min-w-[12rem] flex-1 basis-48">
            <span className="mb-1 block text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Status</span>
            <select name="status" value={status} onChange={(e) => set("status", e.target.value)} className={SELECT} data-testid="filter-status">
              {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="min-w-[14rem] flex-[2] basis-60">
            <span className="mb-1 block text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Search</span>
            <span className="relative block">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input type="search" name="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="SKU, description or storage location" className={`${INPUT} pl-8`} data-testid="filter-q" />
            </span>
          </label>
          {filtered && (
            <button type="button" onClick={() => { setQ(""); setParams(new URLSearchParams(), { replace: true }); }}
              className="inline-flex h-[38px] items-center gap-1 rounded-lg border border-border px-3 text-ui-xs font-semibold hover:bg-accent" data-testid="filter-clear">
              <X size={13} /> Clear
            </button>
          )}
        </form>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-ui-xs text-muted-foreground">
          <span data-testid="positions-count">{d ? <><b className="num text-foreground">{rows.length}</b> positions · <b className={`num ${breached ? "text-warning" : "text-foreground"}`}>{breached}</b> below threshold</> : " "}</span>
          <GaugeLegend />
        </div>
        {res.error && !d ? (
          <ErrorState title="Positions could not load" error={res.error} onRetry={res.refetch} />
        ) : !d ? (
          <SkeletonCard lines={8} />
        ) : (
          <DataTable columns={cols} rows={rows} rowKey={(r) => `${r.site_id}:${r.material_id}`} maxHeight="calc(100vh - 330px)" caption="Inventory positions"
            initialSort={{ key: "status", dir: "asc" }} testId="positions-table"
            onRowClick={(r) => navigate(`/inventory/${encodeURIComponent(r.site_id)}/${encodeURIComponent(r.material_id)}`)}
            empty={filtered
              ? <EmptyState title="No positions match these filters" message="Clear a filter or search for another SKU." />
              : <EmptyState title="No inventory positions yet" message="Seed the demo network from Routing & Settings → Email delivery → Reset demo data." />} />
        )}
      </Card>
    </div>
  );
}
