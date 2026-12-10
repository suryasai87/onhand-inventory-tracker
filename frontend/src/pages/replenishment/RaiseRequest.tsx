import { ArrowRight, Info, Loader2, Save, Send, ShoppingCart } from "lucide-react";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertRefChip, Button, Card, EmptyState, ErrorState, GaugeLegend, PageHeader, RequestRefChip, SELECT, SkeletonCard, StockChip, StockGauge,
  TextArea, TextInput,
} from "../../components";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { api, isConflict, withQuery } from "../../lib/api";
import { cover, date, money, num, qty } from "../../lib/format";
import { MODE } from "../../lib/status";
import type { ActivityEvent, PositionsResponse, ReplenishmentRequest, RequestDraft, RequestInput } from "../../lib/types";

export default function RaiseRequest() {
  const [params, setParams] = useSearchParams();
  const siteId = params.get("site_id") ?? "";
  const materialId = params.get("material_id") ?? "";
  const alertId = params.get("alert_id") ?? "";
  const ready = !!alertId || (!!siteId && !!materialId);
  const draft = useApi<RequestDraft>(ready ? withQuery("/requests/draft", { site_id: siteId, material_id: materialId, alert_id: alertId }) : null);

  return (
    <div data-testid="raise-request">
      <PageHeader title="Raise replenishment" icon={<ShoppingCart size={18} />} meta={ready ? draft : null}
        why="A replenishment request for one site × material position, pre-filled with the recommended quantity and need-by date. Save it as a draft or submit it to the site approver." />
      {!ready ? (
        <PositionPicker onPick={(s, m) => setParams(new URLSearchParams({ site_id: s, material_id: m }), { replace: true })} />
      ) : draft.error && !draft.data ? (
        draft.error.status === 404
          ? <EmptyState title="Nothing to replenish here" message={draft.error.detail} action={<Link to="/inventory" className="mt-1 text-ui-sm font-semibold text-primary hover:underline">Pick a position from on-hand inventory</Link>} />
          : <ErrorState title="The request form could not load" error={draft.error} onRetry={draft.refetch} />
      ) : !draft.data ? (
        <div className="grid gap-4 lg:grid-cols-2"><SkeletonCard lines={6} /><SkeletonCard lines={6} /></div>
      ) : draft.data.existing_open_request ? (
        <ExistingBanner d={draft.data} />
      ) : (
        <DraftForm d={draft.data} alertId={alertId || draft.data.alert?.alert_id || null} onConflict={draft.refetch} />
      )}
    </div>
  );
}

function ExistingBanner({ d }: { d: RequestDraft }) {
  const r = d.existing_open_request!;
  return (
    <div className="glass flex flex-wrap items-center gap-3 rounded-xl border-info/45 p-4" role="status" data-testid="existing-request-banner">
      <Info size={18} className="shrink-0 text-info" />
      <div className="min-w-0 flex-1">
        <div className="text-ui-md font-bold">A request is already open for {d.position.sku} at {d.position.site_code}</div>
        <div className="text-ui-sm text-muted-foreground">One open request per position: follow <span className="font-mono">{r.request_no}</span> ({qty(r.qty, d.position.uom)}) instead of raising another.</div>
      </div>
      <RequestRefChip request={r} />
      <Link to={`/replenishment?focus=${encodeURIComponent(r.request_no)}`} className="inline-flex items-center gap-1 text-ui-sm font-semibold text-primary hover:underline" data-testid="existing-request-link">
        Open {r.request_no} <ArrowRight size={13} />
      </Link>
    </div>
  );
}

function DraftForm({ d, alertId, onConflict }: { d: RequestDraft; alertId: string | null; onConflict: () => void }) {
  const p = d.position;
  const navigate = useNavigate();
  const toast = useToast();
  const [amount, setAmount] = useState(String(d.suggested_qty || p.recommended_qty || p.min_order_qty || ""));
  const [needBy, setNeedBy] = useState(d.need_by_date ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"draft" | "submit" | null>(null);
  const [touched, setTouched] = useState(false);
  // Follow a changed server suggestion (refetch after stock moved) only for fields the user has not edited —
  // a late reset must never clobber typing. The first render already holds the suggestion, so skip the mount run.
  const edited = useRef({ amount: false, needBy: false });
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    if (!edited.current.amount) setAmount(String(d.suggested_qty || p.recommended_qty || p.min_order_qty || ""));
    if (!edited.current.needBy) setNeedBy(d.need_by_date ?? "");
  }, [d.suggested_qty, d.need_by_date, p.recommended_qty, p.min_order_qty]);
  const n = Number(amount);
  const qtyErr = amount.trim() === "" || !Number.isFinite(n) || n <= 0 ? "Quantity must be more than 0" : null;
  const notes = useMemo(() => {
    const out: string[] = [];
    if (Number.isFinite(n) && n > 0 && p.min_order_qty > 0 && n < p.min_order_qty) out.push(`Below the minimum order quantity (${qty(p.min_order_qty, p.uom)})`);
    if (Number.isFinite(n) && n > 0 && p.order_multiple > 1 && Math.abs(n / p.order_multiple - Math.round(n / p.order_multiple)) > 1e-9) out.push(`Not a multiple of ${num(p.order_multiple)} ${p.uom}`);
    if (Number.isFinite(n) && p.usable + p.on_order + n > p.max_level) out.push(`Takes the position above its max level (${qty(p.max_level, p.uom)})`);
    return out;
  }, [n, p]);

  const save = async (submit: boolean) => {
    setTouched(true);
    if (qtyErr || busy) return;
    const body: RequestInput = { site_id: p.site_id, material_id: p.material_id, qty: n, need_by_date: needBy || null, note: note.trim() || null,
      alert_id: alertId, submit };
    setBusy(submit ? "submit" : "draft");
    try {
      const res = await api.post<{ request: ReplenishmentRequest; events: ActivityEvent[] }>("/requests", body);
      const no = res?.request?.request_no;
      toast.success(submit ? `${no ?? "Request"} submitted for approval` : `${no ?? "Request"} saved as a draft`,
        submit ? `${res?.request?.approver?.full_name ?? "The site approver"} has been emailed.` : "Submit it when you are ready.");
      navigate(no ? `/replenishment?focus=${encodeURIComponent(no)}` : "/replenishment");
    } catch (e) {
      if (isConflict(e)) {
        toast.fromError(e, "A request is already open — refreshed");
        onConflict();
      } else {
        toast.fromError(e, "Request not saved");
      }
    } finally {
      setBusy(null);
    }
  };
  const onSubmit = (e: FormEvent) => { e.preventDefault(); void save(true); };

  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Card className="xl:col-span-2" title={<><span className="font-mono">{p.sku}</span> · {p.description}</>} subtitle={`${p.site_code} · ${p.site_name} · ${p.category}`} testId="draft-context">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <StockChip status={p.status} />
          {d.alert && <AlertRefChip alert={d.alert} />}
          <span className="text-ui-xs text-muted-foreground" title={MODE[p.replenishment_mode]?.hint}>{MODE[p.replenishment_mode]?.label}</span>
        </div>
        <StockGauge usable={p.usable} safety={p.safety_stock} reorder={p.reorder_point} max={p.max_level} status={p.status} uom={p.uom} width="100%" />
        <div className="mt-1"><GaugeLegend /></div>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-ui-xs">
          {([
            ["Usable", qty(p.usable, p.uom)], ["Reorder point", qty(p.reorder_point, p.uom)], ["Safety stock", qty(p.safety_stock, p.uom)],
            ["Max level", qty(p.max_level, p.uom)], ["On order", qty(p.on_order, p.uom)], ["ADU", qty(p.adu, p.uom)],
            ["Days of cover", cover(p.days_of_cover)], ["Lead time", `${p.lead_time_days} d`], ["Unit cost", money(p.unit_cost)],
            ["Projected stockout", date(p.projected_stockout_date)],
          ] as const).map(([k, v]) => (
            <div key={k} className="rounded-md border border-border/60 bg-background/30 px-2 py-1.5"><dt className="text-muted-foreground">{k}</dt><dd className="num font-medium">{v}</dd></div>
          ))}
        </dl>
        <div className="mt-3 text-ui-xs text-muted-foreground">
          Supplier: {d.supplier ? <><b className="text-foreground">{d.supplier.name}</b> · {d.supplier.country} · {d.supplier.lead_time_days} d lead time</> : "none on file"}
        </div>
      </Card>
      <Card className="xl:col-span-3" title="Request" subtitle="Pre-filled from the position — change anything before you save." testId="draft-form-card">
        <form onSubmit={onSubmit} noValidate className="space-y-3" data-testid="draft-form">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput label={`Quantity (${p.uom})`} name="qty" type="number" inputMode="decimal" step="any" min={0} value={amount} onChange={(e) => { edited.current.amount = true; setAmount(e.target.value); }}
              error={touched ? qtyErr : null} hint={`Suggested ${qty(d.suggested_qty, p.uom)} · ${money(d.suggested_qty * p.unit_cost)}`} data-testid="draft-qty" />
            <TextInput label="Need by" name="need_by_date" type="date" value={needBy} onChange={(e) => { edited.current.needBy = true; setNeedBy(e.target.value); }} data-testid="draft-needby" />
          </div>
          {notes.length > 0 && (
            <ul className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-ui-xs text-warning" data-testid="draft-warnings">
              {notes.map((t) => <li key={t}>{t}</li>)}
            </ul>
          )}
          <TextArea label="Note" name="note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Optional — context for the approver" data-testid="draft-note" />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
            <span className="text-ui-xs text-muted-foreground">Estimated value <b className="num text-foreground">{Number.isFinite(n) && n > 0 ? money(n * p.unit_cost) : "—"}</b></span>
            <span className="flex flex-wrap gap-2">
              <Button onClick={() => void save(false)} disabled={!!busy} data-testid="draft-save" icon={busy === "draft" ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}>Save draft</Button>
              <Button type="submit" variant="cta" disabled={!!busy} data-testid="draft-submit" icon={busy === "submit" ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}>Submit for approval</Button>
            </span>
          </div>
        </form>
      </Card>
    </div>
  );
}

/** No position in the URL: pick a site, then one of its positions (breached ones first). */
function PositionPicker({ onPick }: { onPick: (siteId: string, materialId: string) => void }) {
  const [site, setSite] = useState("");
  const [material, setMaterial] = useState("");
  const all = useApi<PositionsResponse>("/positions");
  const sites = all.data?.sites ?? [];
  const rank = { STOCKOUT: 0, CRITICAL: 1, LOW: 2, OK: 3, OVERSTOCK: 4 } as const;
  const positions = (all.data?.rows ?? []).filter((r) => r.site_id === site).sort((a, b) => rank[a.status] - rank[b.status] || a.sku.localeCompare(b.sku));
  if (all.error && !all.data) return <ErrorState title="Positions could not load" error={all.error} onRetry={all.refetch} />;
  if (!all.data) return <SkeletonCard lines={3} />;
  if (!sites.length) return <EmptyState title="No sites yet" message="There is nothing to replenish until the network is seeded." />;
  return (
    <Card title="Which position?" subtitle="Requests are raised per site × material. Breached positions are listed first." testId="position-picker">
      <form className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); if (site && material) onPick(site, material); }}>
        <label>
          <span className="mb-1 block text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">Site</span>
          <select name="site_id" value={site} onChange={(e) => { setSite(e.target.value); setMaterial(""); }} className={SELECT} data-testid="pick-site">
            <option value="">Choose a site…</option>
            {sites.map((s) => <option key={s.site_id} value={s.site_id}>{s.site_code} · {s.name}</option>)}
          </select>
        </label>
        <label>
          <span className="mb-1 block text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">Material</span>
          <select name="material_id" value={material} onChange={(e) => setMaterial(e.target.value)} className={SELECT} disabled={!site} data-testid="pick-material">
            <option value="">{site ? "Choose a material…" : "Choose a site first"}</option>
            {positions.map((r) => <option key={r.material_id} value={r.material_id}>{r.sku} · {r.description} — {r.status}</option>)}
          </select>
        </label>
        <Button type="submit" variant="primary" disabled={!site || !material} data-testid="pick-go">Continue</Button>
      </form>
    </Card>
  );
}
